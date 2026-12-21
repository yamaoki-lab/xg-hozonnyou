import { SparkRenderer } from '@sparkjsdev/spark';
import { AmbientLight, Color, DirectionalLight, GridHelper, Object3D, Scene, WebGLRenderer } from 'three';
import type { Camera, ColorRepresentation, Material } from 'three';
import { CameraRig, type CameraTargetPose, type CameraView } from './camera.ts';
import { applyClipBoxes, createClipEdits, WallOverlay } from './clipping.ts';
import type { ClipBoxSpec, SplatEditTarget, WallBoxSpec } from './clipping.ts';
import { FlightLayer } from './flight-layer.ts';
import { RenderLoopController, type AnimationFrameScheduler } from './lifecycle.ts';
import {
  applyMapTransform,
  MapLoader,
  type ManagedMapMesh,
  type MapLoadRequest,
  type MapMeshFactory,
} from './map-loader.ts';
import { resolveThemeColors } from './theme.ts';
import type { XgErrorDetail, XgLoadDetail, XgLoadProgressDetail, XgMapTransform, XgVec3 } from './types.ts';

export interface EngineThemeColors {
  readonly background: ColorRepresentation;
  readonly gridCenter: ColorRepresentation;
  readonly gridLine: ColorRepresentation;
}

export interface EngineRendererLike {
  readonly domElement: HTMLCanvasElement;
  setPixelRatio(value: number): void;
  setSize(width: number, height: number, updateStyle?: boolean): void;
  render(scene: Scene, camera: Camera): void;
  dispose(): void;
  forceContextLoss?(): void;
}

export interface EngineSparkLike extends Object3D {
  dispose(): void;
}

export interface XgViewEngineCallbacks {
  readonly onProgress: (detail: XgLoadProgressDetail) => void;
  readonly onLoad: (detail: XgLoadDetail) => void;
  readonly onError: (detail: XgErrorDetail) => void;
}

export interface XgViewEngineDeps {
  readonly createRenderer?: (canvas: HTMLCanvasElement) => EngineRendererLike;
  readonly createSpark?: (renderer: EngineRendererLike) => EngineSparkLike;
  readonly createMesh?: MapMeshFactory;
  readonly attachControls?: (rig: CameraRig, canvas: HTMLCanvasElement) => void;
  readonly scheduler?: AnimationFrameScheduler;
}

export interface XgViewEngineOptions {
  readonly canvas: HTMLCanvasElement;
  readonly callbacks: XgViewEngineCallbacks;
  readonly themeColors?: EngineThemeColors;
  readonly showGrid?: boolean;
  readonly gridSize?: number;
  readonly gridDivisions?: number;
  readonly deps?: XgViewEngineDeps;
}

const DEFAULT_GRID_SIZE = 200;
const DEFAULT_GRID_DIVISIONS = 200;

function disposeMaterial(material: Material | Material[]): void {
  if (Array.isArray(material)) {
    for (const item of material) item.dispose();
    return;
  }
  material.dispose();
}

function isSplatEditTarget(mesh: ManagedMapMesh): mesh is ManagedMapMesh & SplatEditTarget {
  return 'edits' in mesh;
}

// Three.js + SparkRenderer シーン, 各レイヤ, 2 段階描画ループを統合管理する描画エンジン.
export class XgViewEngine {
  readonly scene = new Scene();
  readonly cameraRig = new CameraRig();
  readonly wallOverlay = new WallOverlay();
  readonly flightLayer = new FlightLayer();

  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: XgViewEngineCallbacks;
  private readonly renderer: EngineRendererLike;
  private readonly spark: EngineSparkLike;
  private readonly mapLoader: MapLoader;
  private readonly loop: RenderLoopController;
  private readonly gridSize: number;
  private readonly gridDivisions: number;

  private gridHelper: GridHelper | null = null;
  private showGrid: boolean;
  private mapTransform: XgMapTransform | null = null;
  private clipBoxes: readonly ClipBoxSpec[] = [];
  private flightPose: CameraTargetPose | null = null;
  private visible = true;
  private contextLost = false;
  private disposed = false;

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.syncVisibility();
    const message = 'WebGL コンテキストが失われました.';
    this.callbacks.onError({
      phase: 'webgl',
      code: 'webgl-context-lost',
      error: new Error(message),
      message,
    });
  };

  private readonly onContextRestored = (): void => {
    this.contextLost = false;
    this.syncVisibility();
  };

  constructor(options: XgViewEngineOptions) {
    this.canvas = options.canvas;
    this.callbacks = options.callbacks;
    this.showGrid = options.showGrid ?? true;
    this.gridSize = options.gridSize ?? DEFAULT_GRID_SIZE;
    this.gridDivisions = options.gridDivisions ?? DEFAULT_GRID_DIVISIONS;

    const deps = options.deps;
    this.renderer =
      deps?.createRenderer?.(this.canvas) ??
      new WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.spark =
      deps?.createSpark?.(this.renderer) ??
      new SparkRenderer({ renderer: this.renderer as WebGLRenderer });

    this.scene.add(new AmbientLight(0xffffff, 1));
    const directionalLight = new DirectionalLight(0xffffff, 1);
    directionalLight.position.set(10, 20, 10);
    this.scene.add(directionalLight);
    this.scene.add(this.spark);
    this.scene.add(this.wallOverlay.group);
    this.scene.add(this.flightLayer.group);

    if (deps?.attachControls) {
      deps.attachControls(this.cameraRig, this.canvas);
    } else {
      this.cameraRig.attachControls(this.canvas);
    }

    this.mapLoader = new MapLoader(deps?.createMesh);
    this.applyTheme(options.themeColors ?? resolveThemeColors('dark'));

    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored);

    this.loop = new RenderLoopController(
      deps?.scheduler ?? {
        request: (cb) => window.requestAnimationFrame(cb),
        cancel: (handle) => window.cancelAnimationFrame(handle),
      },
      (nowMs) => {
        this.cameraRig.update(this.flightPose, nowMs);
        this.renderer.render(this.scene, this.cameraRig.activeCamera);
      },
    );
  }

  get isRunning(): boolean {
    return this.loop.isRunning;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  setConnected(connected: boolean): void {
    if (this.disposed) return;
    this.loop.setConnected(connected);
  }

  setVisible(visible: boolean): void {
    if (this.disposed) return;
    this.visible = visible;
    this.syncVisibility();
  }

  setDocumentHidden(hidden: boolean): void {
    if (this.disposed) return;
    this.loop.setDocumentHidden(hidden);
  }

  setSize(width: number, height: number, devicePixelRatio = 1): void {
    if (this.disposed) return;
    const safeWidth = Number.isFinite(width) ? Math.max(0, width) : 0;
    const safeHeight = Number.isFinite(height) ? Math.max(0, height) : 0;
    if (safeWidth > 0 && safeHeight > 0) {
      const safeDpr = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
      this.renderer.setPixelRatio(Math.min(safeDpr, 2));
      this.renderer.setSize(safeWidth, safeHeight, false);
      this.cameraRig.resize(safeWidth, safeHeight);
    }
    this.loop.setSize(safeWidth, safeHeight);
  }

  async loadMap(request: MapLoadRequest): Promise<void> {
    if (this.disposed) return;
    this.mapTransform = request.mapTransform;
    await this.mapLoader.load(request, {
      onAttach: (mesh) => {
        // 読み込み待ち中に updateMapTransform() で更新された最新の補正を確実に適用する.
        applyMapTransform(mesh, this.mapTransform);
        if (mesh instanceof Object3D) this.scene.add(mesh);
        if (isSplatEditTarget(mesh)) {
          applyClipBoxes(mesh, this.clipBoxes);
        }
      },
      onProgress: this.callbacks.onProgress,
      onLoad: this.callbacks.onLoad,
      onError: this.callbacks.onError,
    });
  }

  updateMapTransform(transform: XgMapTransform | null): void {
    if (this.disposed) return;
    this.mapTransform = transform;
    this.mapLoader.updateTransform(transform);
  }

  setCameraView(view: CameraView): void {
    if (this.disposed) return;
    this.cameraRig.setView(view);
    // ドローン視点 (FPV) では自機マーカーが視界を塞がないよう抑止する.
    this.flightLayer.setMarkerSuppressed(view === 'drone');
  }

  resetCamera(): void {
    if (this.disposed) return;
    this.cameraRig.resetMapCamera();
    this.cameraRig.resetChaseFollow();
  }

  setShowGrid(show: boolean): void {
    if (this.disposed) return;
    this.showGrid = show;
    if (this.gridHelper) this.gridHelper.visible = show;
  }

  applyTheme(colors: EngineThemeColors): void {
    if (this.disposed) return;
    this.scene.background = new Color(colors.background);
    this.disposeGrid();
    const grid = new GridHelper(
      this.gridSize,
      this.gridDivisions,
      colors.gridCenter,
      colors.gridLine,
    );
    grid.visible = this.showGrid;
    this.gridHelper = grid;
    this.scene.add(grid);
  }

  setClipBoxes(boxes: readonly ClipBoxSpec[]): void {
    if (this.disposed) return;
    const mesh = this.mapLoader.mesh;
    if (mesh && isSplatEditTarget(mesh)) {
      applyClipBoxes(mesh, boxes);
    } else {
      // マップ読み込み前でも不正な指定を即座に検出する.
      createClipEdits(boxes);
    }
    this.clipBoxes = [...boxes];
  }

  setWalls(walls: readonly WallBoxSpec[]): void {
    if (this.disposed) return;
    this.wallOverlay.setWalls(walls);
  }

  setFlightPose(pose: CameraTargetPose | null): void {
    if (this.disposed) return;
    this.flightLayer.setPose(pose);
    this.flightPose = pose;
  }

  setFlightTrail(points: readonly XgVec3[]): void {
    if (this.disposed) return;
    this.flightLayer.setTrail(points);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loop.dispose();
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.mapLoader.dispose();
    this.wallOverlay.dispose();
    this.flightLayer.dispose();
    this.cameraRig.dispose();
    this.disposeGrid();
    this.spark.removeFromParent();
    this.spark.dispose();
    this.renderer.dispose();
    // 要素本体は再接続ごとに新しい <canvas> を生成するため, ここで WebGL コンテキストを即座に返却する.
    this.renderer.forceContextLoss?.();
  }

  private syncVisibility(): void {
    this.loop.setVisible(this.visible && !this.contextLost);
  }

  private disposeGrid(): void {
    if (!this.gridHelper) return;
    this.gridHelper.removeFromParent();
    this.gridHelper.geometry.dispose();
    disposeMaterial(this.gridHelper.material);
    this.gridHelper = null;
  }
}
