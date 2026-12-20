// =============================================================================
// IMPORTS
// =============================================================================

import * as THREE from "three";

// Extend window to include THREE for debugging/external access
declare global {
  interface Window {
    THREE?: typeof THREE;
  }
}

import {
  NestedGroup,
  ObjectGroup,
  isObjectGroup,
  isCompoundGroup,
} from "../scene/nestedgroup.js";
import { Grid } from "../scene/grid.js";
import { AxesHelper } from "../scene/axes.js";
import { OrientationMarker } from "../scene/orientation.js";
import { PivotMarker } from "../scene/pivot-marker.js";
import {
  Annotations,
  createAnnotations,
  edgeHighlight,
} from "../scene/annotations.js";
import type { AnnotationsData } from "../scene/annotations.js";
import type { Rect as AnnotationRect } from "../scene/annotations.js";
import { TreeView, States } from "../ui/treeview.js";
import { ContextMenu } from "../ui/context-menu.js";
import { SplitDivider } from "../ui/split-divider.js";
import { escapeHtml } from "../ui/info.js";
// TreeData and StateValue available if needed for tree manipulation
import { Timer } from "../utils/timer.js";
import { Clipping } from "../scene/clipping.js";
import { Animation } from "../scene/animation.js";
import {
  isEqual,
  KeyMapper,
  scaleLight,
  deepDispose,
  isOrthographicCamera,
  isLineSegments2,
  toVector3Tuple,
  copyText,
  formatPoint,
  toQuaternionTuple,
} from "../utils/utils.js";
import type { DisposableTree } from "../utils/utils.js";
import { ShapeRenderer } from "../scene/render-shape.js";
import type { ShapeTreeData, RenderResult } from "../scene/render-shape.js";
import type { KeyMappingConfig } from "../utils/utils.js";
import { Controls } from "../camera/controls.js";
import { SpaceMouse, type SpaceMouseOptions } from "../camera/spacemouse.js";
import {
  Camera,
  CAMERA_DIRECTIONS,
  isCameraDirection,
  type CameraDirection,
} from "../camera/camera.js";
import {
  BoundingBox,
  BoxHelper,
  ComponentProxy,
  PointMarker,
} from "../scene/bbox.js";
import { Tools, type ToolResponse } from "../tools/cad_tools/tools.js";
import { dotRadius, measureConeLength } from "../tools/cad_tools/measure.js";
import { worldPerPixel } from "../rendering/clip-style.js";
import { MeshMeasureBackend } from "../tools/cad_tools/mesh-measure.js";
import { version } from "../_version.js";
import {
  IdPicker,
  clipSignature,
  resolvePath,
  isShapeFilter,
  type PathTarget,
  SHAPE_FILTERS,
  type ShapeFilter,
} from "../rendering/id-picking.js";
import { CapOutlinePass } from "../rendering/cap-outline.js";
import { SplitView, type SplitOptions } from "../rendering/split-view.js";
import {
  MoveLoop,
  type GroupMove,
  type MovesOptions,
  type MovesStopReason,
} from "../scene/moves.js";
import { GroupPoses, type GroupPosesPause } from "../scene/poses.js";
import {
  JointGizmoController,
  type JointExtent,
  type JointGizmo,
  type JointGizmoCallbacks,
  type JointGizmoHandle,
} from "../scene/joint-gizmos.js";
import {
  CollisionIndex,
  type CollisionOptions,
  type CollisionPair,
} from "../scene/collisions.js";
import { type PickedComponent } from "../rendering/picked.js";
import {
  PickingController,
  type ContextMenuTarget,
  type PickedComponentRef,
} from "./picking-controller.js";
import {
  agentReference,
  type ReferencedComponent,
  type ReferencedCut,
} from "./agent-reference.js";
import { StudioManager } from "./studio-manager.js";
import { ViewerState } from "./viewer-state.js";
import { logger } from "../utils/logger.js";
import {
  isInstancedFormat,
  decodeInstancedFormat,
  decodeInlineBuffers,
} from "../utils/decode-instances.js";
import type { CompareButtonOptions, Display } from "../ui/display.js";
import type { Vector3Tuple, QuaternionTuple } from "three";
import {
  CollapseState,
  type ZebraColorScheme,
  type ZebraMappingMode,
  type StudioToneMapping,
  type StudioTextureMapping,
  type StudioBackground,
  type NotificationCallback,
  type RenderOptions,
  type ViewerOptions,
  type Shapes,
  type VisibilityState,
  type StateChange,
  type ActiveTab,
  type Axis,
  type ClipIndex,
  type ThemeInput,
  type BoundingBoxFlat,
  type Keymap,
} from "./types.js";

/**
 * Pivot sphere size relative to the measure tool's zero-distance dot: 5 px instead
 * of 6 across on a 960 x 720 canvas (user decision 2026-11-11, after comparing 6,
 * 5, 4.5 and 4 px).
 */
const PIVOT_MARKER_SCALE = 5 / 6;

/** Delay after the last camera change before the clip cap outline is drawn again. */
const CAP_OUTLINE_SETTLE_MS = 150;

/**
 * The colour of collisions ({@link Viewer.checkCollisions}): a plain red,
 * apart from the hover and selection highlights. The lines where colliding
 * parts cross are drawn in it, {@link COLLISION_LINE_PX} wide.
 */
const COLLISION_COLOR = 0xe00000;
const COLLISION_LINE_PX = 4;

/**
 * How far a colliding part's own colour moves toward {@link COLLISION_COLOR}:
 * enough to find the two parts of a pair, light enough that a big part (a base
 * plate) does not turn the view red; the crossing lines say where.
 */
const COLLISION_TINT = 0.2;

/**
 * Opacity of a ghosted part's edges ("Make transparent" in the context menu):
 * enough to read its outline, faint beside the edges of the opaque parts.
 */
const GHOST_EDGE_OPACITY = 0.2;

/**
 * Why the viewer renders continuously (see {@link Viewer.setLoopReason}): an
 * animation is playing, a measure/select tool is active, or a screenshot is taken.
 */
export type LoopReason = "animation" | "tool" | "capture" | "moves";

/**
 * How long the render loop keeps running after the last input while a measure or
 * select tool is active. Long enough for what the input sets off to be drawn (a
 * hover or selection highlight, the measurement panel finding its place), short
 * enough that a page left alone with a tool on goes quiet within a second.
 */
const TOOL_LOOP_LINGER_MS = 1000;

/**
 * Input that may change what a tool draws. Listened for on the whole document:
 * the measurement panel is dragged with document-level mouse events, and moving
 * over the tree highlights faces.
 */
const TOOL_INPUT_EVENTS = [
  "pointerdown",
  "pointermove",
  "pointerup",
  "wheel",
  "keydown",
  "keyup",
] as const;

// =============================================================================
// TYPE DEFINITIONS
// =============================================================================

/**
 * Material settings for the viewer.
 */
interface MaterialSettings {
  ambientIntensity: number;
  directIntensity: number;
  metalness: number;
  roughness: number;
}

/**
 * Bounding box tracking for the last selected object.
 */
interface LastBboxInfo {
  /** Tree leaf of the pick. */
  id: string;
  /** What the box wraps: the picked component, or the leaf for an object box. */
  component: string;
  /** The box, or the marker of a picked vertex. */
  bbox: BoxHelper | PointMarker;
  /** Stand-in for a component inside a solid, else null. */
  proxy: ComponentProxy | null;
  needsUpdate: boolean;
}

/**
 * Camera location settings.
 */
interface CameraLocationSettings {
  position: number[];
  quaternion: number[];
  target: number[];
  zoom: number;
}

/**
 * Reset location settings from controls.
 */
interface ResetLocation {
  target0: THREE.Vector3;
  position0: THREE.Vector3;
  quaternion0: THREE.Quaternion;
  zoom0: number;
}

/**
 * Keymap configuration - re-export from utils for API compatibility.
 */
type KeymapConfig = Partial<KeyMappingConfig>;

/**
 * Mesh with an index property (used for clipping plane meshes).
 */
interface IndexedMesh extends THREE.Mesh {
  index: ClipIndex;
}

/**
 * Type guard to check if an Object3D is an IndexedMesh.
 */
function isIndexedMesh(obj: THREE.Object3D): obj is IndexedMesh {
  return (
    "isMesh" in obj &&
    obj.isMesh === true &&
    "index" in obj &&
    typeof (obj as IndexedMesh).index === "number"
  );
}

/**
 * Material with clippingPlanes property.
 */
interface ClippableMaterial extends THREE.Material {
  clippingPlanes: THREE.Plane[];
}

/**
 * Type guard to check if a material has clippingPlanes.
 */
function isClippableMaterial(
  mat: THREE.Material | THREE.Material[],
): mat is ClippableMaterial {
  return !Array.isArray(mat) && "clippingPlanes" in mat;
}

/**
 * Image capture result.
 */
interface ImageResult {
  task: string;
  dataUrl: string | ArrayBuffer | null;
}

/** Options of {@link Viewer.captureView}. */
export interface CaptureViewOptions {
  /**
   * Preset view: "iso", "front", "rear", "left", "right", "top" or "bottom"; or
   * "current", the user's camera as it is (no direction, fit, zoom or ortho).
   */
  view?: CameraDirection | "current";
  /**
   * Look from this direction instead of a preset: a vector in world coordinates
   * from the target towards the camera, e.g. [1, -1, 0.5].
   */
  direction?: THREE.Vector3Tuple;
  /**
   * Paths of faces, edges, vertices ("/box/faces/faces_3") or objects ("/box")
   * to frame: the camera aims at the centre of their box and zooms until they
   * fill the image as the whole model does at zoom 1. Default: the whole model.
   */
  fit?: string[];
  /** Zoom factor; with `fit`, on top of the fitted zoom. Default 1. */
  zoom?: number;
  /** Orthographic (true) or perspective (false); default: the user's projection. */
  ortho?: boolean;
  /**
   * Keep the user's clip planes in the image; default false (no clipping), for
   * "current" true (as the user sees it).
   */
  clip?: boolean;
}

/** Why part positions in an image differ from the modelled ones, or null. */
export type Displacement = "explode" | "animation" | "moves" | null;

/** Result of {@link Viewer.captureView}. */
export interface CaptureViewResult {
  /** The image as a PNG data URL, at the canvas size and pixel ratio. */
  dataUrl: string;
  /** The camera the image was rendered with. */
  camera: {
    /** The preset, "current" for the user's camera, or null for a `direction`. */
    view: CameraDirection | "current" | null;
    ortho: boolean;
    position: THREE.Vector3Tuple;
    target: THREE.Vector3Tuple;
    up: THREE.Vector3Tuple;
    zoom: number;
  };
  /** Whether the parts are shown displaced (explode, a started animation, a move loop). */
  displaced: Displacement;
}

/**
 * Backend response structure.
 */
interface BackendResponse {
  subtype: string;
  [key: string]: unknown;
}

/**
 * Type guard to check if a BackendResponse is a ToolResponse.
 */
function isToolResponse(
  response: BackendResponse,
): response is BackendResponse & ToolResponse {
  return response.subtype === "tool_response" && "tool_type" in response;
}

/**
 * Display options for viewer construction.
 */
interface DisplayOptionsInternal {
  measureTools?: boolean;
  externalMeasurementBackend?: boolean;
  selectTool?: boolean;
  explodeTool?: boolean;
  zscaleTool?: boolean;
  zebraTool?: boolean;
  glass?: boolean;
  tools?: boolean;
  canvas?: HTMLCanvasElement;
  gl?: WebGLRenderingContext | WebGL2RenderingContext;
  keymap?: KeymapConfig;
  locale?: string;
  labels?: Record<string, string>;
  [key: string]: unknown;
}

/**
 * State that exists only after render() and before clear().
 * Groups all resources that are created together during rendering.
 */
export interface RenderedState {
  // Core THREE.js objects
  scene: THREE.Scene;
  ambientLight: THREE.AmbientLight;
  directLight: THREE.DirectionalLight;

  // Camera and controls
  camera: Camera;
  controls: Controls;

  // Helpers
  gridHelper: Grid;
  axesHelper: AxesHelper;
  clipping: Clipping;
  orientationMarker: OrientationMarker;
  pivotMarker: PivotMarker;

  // Reassigned on each render() / reload
  nestedGroup: NestedGroup;
  treeview: TreeView;
}

// =============================================================================
// VIEWER CLASS
// =============================================================================

/**
 * Main CAD viewer class that manages the 3D scene, rendering, and user interaction.
 *
 * The Viewer is created by Display and handles:
 * - WebGL rendering with Three.js
 * - Camera management (orthographic/perspective)
 * - Scene graph with CAD objects (NestedGroup/ObjectGroup)
 * - Clipping planes
 * - Material settings
 * - Animation playback
 * - Object picking and selection
 *
 * ## Lifecycle
 * 1. Created by Display constructor
 * 2. `render()` called to display CAD shapes
 * 3. User interacts via UI (calls setter methods)
 * 4. `clear()` to remove shapes (optional)
 * 5. `dispose()` for cleanup
 *
 * ## State Management
 * All state is centralized in `ViewerState`. Use getter/setter methods
 * rather than accessing state directly.
 *
 * @example
 * ```typescript
 * // Access via Display
 * const display = new Display(container, options);
 * display.render(shapes, states, options);
 *
 * // Access viewer methods
 * display.viewer.setAxes(true);
 * display.viewer.switchCamera(false); // perspective
 * ```
 *
 * @public
 */
class Viewer {
  // ---------------------------------------------------------------------------
  // Properties
  // ---------------------------------------------------------------------------

  // State management
  state: ViewerState;
  notifyCallback: NotificationCallback | null;
  pinAsPngCallback: ((data: ImageResult) => void) | null;
  updateMarker: boolean;
  ready: boolean;

  // Always available (set in constructor)
  display!: Display;
  renderer!: THREE.WebGLRenderer;
  private _externalGl: boolean;
  onAfterRender: (() => void) | null;
  mouse!: THREE.Vector2;
  cadTools!: Tools;
  /**
   * Internal mesh-based measurement backend, used when
   * `externalMeasurementBackend === false` (the default). Resolves component paths
   * against the compact group's {@link MeshGeometrySource}.
   */
  meshBackend!: MeshMeasureBackend;
  animation!: Animation;
  clipNormals!: [THREE.Vector3, THREE.Vector3, THREE.Vector3];

  // Render-time state: created in render(), cleared in clear()
  private _rendered: RenderedState | null;

  /**
   * Get rendered state, throwing if not yet rendered.
   */
  get rendered(): RenderedState {
    if (!this._rendered) {
      throw new Error("Viewer.render() must be called before this operation");
    }
    return this._rendered;
  }

  // Data objects (set in render, cleared in clear)
  tree: ShapeTreeData | null;
  bbox: BoundingBox | null;
  bb_max: number;
  bb_radius!: number;
  private _stencilCSize: number;
  private _treeNeedsRebuild: boolean;
  private _pendingDisposal: THREE.Object3D[];
  // The previous model's scene, clipping and group, which clear() disposes
  // only after the next paint (`_disposeAfterPaint`).
  private _disposeLater: Parameters<typeof deepDispose>[0][] = [];
  private _disposeTimer: ReturnType<typeof setTimeout> | null = null;
  shapes: Shapes | null;
  gridSize!: number;

  // Animation
  hasAnimationLoop: boolean;
  mixer: THREE.AnimationMixer | null;
  continueAnimation: boolean;
  /** Reasons for continuous rendering; the render loop runs while any is set. */
  private _loopReasons = new Set<LoopReason>();
  /** The frame the render loop has requested, while one is pending. */
  private _loopFrame: number | null = null;
  /** Whether a measure or select tool is on, see {@link setToolActive}. */
  private _toolActive = false;
  /** Ends the tool's claim on the render loop {@link TOOL_LOOP_LINGER_MS} after input. */
  private _toolLoopTimer: ReturnType<typeof setTimeout> | null = null;
  clipAction: THREE.AnimationAction | null;

  // Shape rendering
  shapeRenderer: ShapeRenderer | null;

  // Camera
  camera_distance: number;

  // Material settings
  materialSettings: MaterialSettings | null;
  renderOptions: RenderOptions | null;

  // Selection tracking
  lastNotification: Record<string, unknown>;
  lastBbox: LastBboxInfo | null;
  // Hide-undo stack: each meta-double-click hide pushes the leaf id + its pre-hide
  // state; meta-double-click on empty space pops and restores the last one. Lets a
  // hidden object be brought back without the tree (e.g. in Studio, where it's hidden).
  private _hiddenUndo: { id: string; state: VisibilityState }[] = [];
  lastPosition: THREE.Vector3 | null;
  bboxNeedsUpdate: boolean;
  keepHighlight: boolean;

  // Compact-graph tree + nested group (rebuilt on each render / reload)
  compactTree: ShapeTreeData | null;
  compactNestedGroup: NestedGroup | null;

  // Snapshots used to mark the pick buffer stale only on an actual view/clip change.
  // float64 snapshot of the camera world matrix (NOT Float32Array — storing the
  // float64 `matrixWorld.elements` into a Float32Array truncates, making every
  // next-frame comparison unequal and dirtying the pick buffer every frame).
  private _lastPickCam: number[] | null = null;
  private _lastPickProj: number[] | null = null;
  private _lastClipSig = "";
  // When true, update() is a no-op. Used to batch a run of state setters in render()
  // (e.g. the clip-plane init) into a single paint instead of one paint per setter.
  private _suppressUpdate = false;
  // Whether a paint held back by `batchUpdates` was to notify its camera changes.
  private _heldPaintNotifies = false;
  // Between the controls' "start" and "end" events: the pivot sphere is shown while
  // the interaction is a rotate drag around a pivot.
  private _dragActive = false;
  // Whether the last frame drew the pivot sphere, so "end" knows it must repaint.
  private _pivotMarkerDrawn = false;
  // Zebra settings are pushed to the lazily-created ZebraTools ONCE per model load (on
  // first activation), not on every tree↔zebra toggle. Reset to false in render().
  private _zebraSettingsApplied = false;

  // GPU id-based picker. Created/attached per render() once the scene + compact
  // registry exist; drives hover, selection, measure and double-click pick.
  idPicker: IdPicker | null = null;
  /** Outline of the clip caps; created on first use, kept across renders. */
  private _capOutline: CapOutlinePass | null = null;
  /** Camera world + projection matrix of the previous outline frame (motion test). */
  private _capOutlineCamera: number[] = [];
  /** Pending redraw that adds the outline once the camera has settled. */
  private _capOutlineSettle: ReturnType<typeof setTimeout> | null = null;

  // All pointer-driven picking (hover/select/double-click + selection state).
  pickingController: PickingController;

  /** The SpaceMouse driver connection, see {@link setSpaceMouse}. */
  private _spaceMouse: SpaceMouse | null = null;

  /** The right-click menu on parts, see {@link openContextMenu}. */
  private _contextMenu: ContextMenu;

  /** Two groups either side of a divider, see {@link setSplit}; null without. */
  private _split: SplitView | null = null;
  /** The split's divider over the CAD view; there while {@link _split} is. */
  private _splitDivider: SplitDivider | null = null;

  /** Groups gliding back and forth, see {@link startMoves}; null without. */
  private _moves: MoveLoop | null = null;
  /** Starts the render loop again when the moving groups' pause ends. */
  private _movesResumeTimer: ReturnType<typeof setTimeout> | null = null;

  /** Makes the annotation layer of the model on screen, see {@link setAnnotations}. */
  private _makeAnnotations:
    | ((data: AnnotationsData | null | undefined) => Annotations | null)
    | null = null;
  /** The joints' values for annotations, see {@link setAnnotationValues}. */
  private _annotationValues: Record<string, number> = {};
  /** The host's elements annotation plates keep out of, see {@link setAnnotationKeepOut}. */
  private _annotationKeepOut: (() => Element[]) | null = null;
  /** The model's group poses, see {@link setGroupPoses}; null until set. */
  private _poses: GroupPoses | null = null;
  /** Why the poses are held back, see {@link groupPosesPausedBy}. */
  private _posesPause: GroupPosesPause | null = null;
  /** Told when the poses are held back or drawn again. */
  private _posesPauseListener:
    | ((reason: GroupPosesPause | null) => void)
    | null = null;
  /** The model's parts for {@link checkCollisions}; built on first check. */
  private _collisions: CollisionIndex | null = null;
  /** The lines {@link checkCollisions} drew where parts cross, in the scene. */
  private _collisionLines: THREE.Group | null = null;
  /** The host's joint gizmos and dragging, see {@link setJointGizmos}; null while locked. */
  private _jointGizmos: JointGizmoController | null = null;
  /** The parts {@link checkCollisions} tinted, with their own colours. */
  private _collisionTint = new Map<
    string,
    {
      group: ObjectGroup;
      color: THREE.Color | null;
      back: THREE.Color | null;
    }
  >();

  // Studio mode orchestration (owns composer, floor, shadow lights, env manager)
  private _studioManager!: StudioManager;

  /** Environment manager — proxied from StudioManager for display.ts access. */
  get envManager() {
    return this._studioManager.envManager;
  }

  /** True while the Studio (presentation) tab owns the render. PickHost member. */
  get studioActive(): boolean {
    return this._studioManager.isActive;
  }
  // Z-scale
  zScale!: number;
  /** Whether the attached animation has moved parts (Play or time slider, not stopped since). */
  private _animationStarted = false;

  // Deprecated properties (kept for compatibility)
  clipNormal0: Vector3Tuple | null;
  clipNormal1: Vector3Tuple | null;
  clipNormal2: Vector3Tuple | null;
  keymap: KeymapConfig | null;
  info: DisposableTree | null;

  // ---------------------------------------------------------------------------
  // Constructor & Initialization
  // ---------------------------------------------------------------------------

  /**
   * Create Viewer.
   * @param display - The Display object.
   * @param options - configuration parameters.
   * @param notifyCallback - The callback to receive changes of viewer parameters.
   * @param pinAsPngCallback - Optional callback for PNG pinning.
   * @param updateMarker - enforce to redraw orientation marker after every ui activity
   */
  constructor(
    display: Display,
    options: DisplayOptionsInternal,
    notifyCallback: NotificationCallback | null,
    pinAsPngCallback: ((data: ImageResult) => void) | null = null,
    updateMarker: boolean = true,
  ) {
    // Create centralized state from options (single source of truth)
    this.state = new ViewerState(options);

    // Register callback for external notifications from state changes during runtime
    // Initial config sync is handled explicitly in render() via notifyCallback
    this.state.setExternalNotifyCallback((input) => {
      const notifications = Array.isArray(input) ? input : [input];
      const changes: Record<string, unknown> = {};
      for (const { key, change } of notifications) {
        // Convert THREE.Vector3 to array for external notification
        const value =
          change.new instanceof THREE.Vector3
            ? change.new.toArray()
            : change.new;
        changes[key] = value;
      }
      this.checkChanges(changes, true);
    });

    this.notifyCallback = notifyCallback;
    this.pinAsPngCallback = pinAsPngCallback;
    this.updateMarker = updateMarker;
    this.onAfterRender = null;

    this.hasAnimationLoop = false;

    this.display = display;
    this._contextMenu = new ContextMenu(display.container);

    if (options.keymap) {
      this.setKeyMap({
        ...ViewerState.DISPLAY_DEFAULTS.keymap,
        ...options.keymap,
      });
    } else {
      this.setKeyMap(ViewerState.DISPLAY_DEFAULTS.keymap);
    }

    window.THREE = THREE;

    // Render-time state starts as null
    this._rendered = null;

    this.tree = null;
    this.bbox = null;
    this.bb_max = 0;
    this._stencilCSize = 0;
    this._treeNeedsRebuild = false;
    this._pendingDisposal = [];
    this.cadTools = new Tools(this);
    this.meshBackend = new MeshMeasureBackend(
      () => this.compactNestedGroup?.meshGeometry ?? null,
    );

    this.ready = false;
    this.mixer = null;
    this.clipAction = null;
    this.animation = new Animation("|");
    this.continueAnimation = true;
    this.shapeRenderer = null;
    this.materialSettings = null;
    this.renderOptions = null;

    this.clipNormals = [
      new THREE.Vector3(-1, 0, 0),
      new THREE.Vector3(0, -1, 0),
      new THREE.Vector3(0, 0, -1),
    ];

    this.camera_distance = 0;

    this.mouse = new THREE.Vector2();

    // setup renderer — support externally provided canvas and/or WebGL context
    const rendererParams: THREE.WebGLRendererParameters = {
      alpha: true,
      antialias: true,
      stencil: true,
    };
    if (options.canvas) {
      rendererParams.canvas = options.canvas;
    }
    if (options.gl) {
      rendererParams.context = options.gl;
    }
    this._externalGl = !!(options.canvas || options.gl);
    this.renderer = new THREE.WebGLRenderer(rendererParams);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(this.state.get("cadWidth"), this.state.get("height"));
    this.renderer.setClearColor(0xffffff, 0);
    this.renderer.autoClear = false;

    // Create studio manager (env, floor, composer created lazily inside)

    this.lastNotification = {};
    this.lastBbox = null;

    this.compactTree = null;
    this.compactNestedGroup = null;

    this.lastPosition = null;
    this.bboxNeedsUpdate = false;

    this.keepHighlight = false;

    this.shapes = null;

    // Deprecated properties
    this.clipNormal0 = null;
    this.clipNormal1 = null;
    this.clipNormal2 = null;
    this.keymap = null;
    this.info = null;

    // All pointer-driven picking. Its constructor attaches the always-on hover
    // listeners; double-click pick is on by default (off while a tool is active).
    this.pickingController = new PickingController(this);
    this.pickingController.setPickHandler(true);

    this.renderer.domElement.addEventListener("contextmenu", (e: Event) =>
      e.stopPropagation(),
    );

    this.display.setupUI(this, this.renderer.domElement);

    // Create studio manager (owns env, floor, composer, shadows, subscriptions)
    this._studioManager = new StudioManager({
      renderer: this.renderer,
      state: this.state,
      isRendered: () => this._rendered !== null,
      getScene: () => this.rendered.scene,
      getCamera: () => this.rendered.camera,
      getAmbientLight: () => this.rendered.ambientLight,
      getDirectLight: () => this.rendered.directLight,
      getNestedGroup: () => this.rendered.nestedGroup,
      getClipping: () => this.rendered.clipping,
      getBbox: () => this.bbox,
      getLastBboxId: () => this.lastBbox?.id ?? null,
      setAxes: (flag, notify) => this.setAxes(flag, notify),
      setGrids: (grids, notify) => this.setGrids(grids, notify),
      setOrtho: (flag, notify) => this.setOrtho(flag, notify),
      update: (updateMarker, notify) => this.update(updateMarker, notify),
      dispatchEvent: (event) => this.display.container.dispatchEvent(event),
      onSelectionChanged: (id) => this.display.onSelectionChanged(id),
    });

    console.debug("three-cad-viewer: WebGL Renderer created");
  }

  /**
   * Return three-cad-viewer version as semver string.
   * @returns semver version
   * @public
   */
  version(): string {
    return version;
  }

  /**
   * Apply render options and build materialSettings object.
   * Called by render() after state is populated with render options.
   * @param options - The provided options object for rendering.
   */
  setRenderDefaults(options: RenderOptions): void {
    // Update state with any render-specific options
    this.state.updateRenderState(options, true);

    // Build materialSettings from current state
    this.materialSettings = {
      ambientIntensity: this.state.get("ambientIntensity"),
      directIntensity: this.state.get("directIntensity"),
      metalness: this.state.get("metalness"),
      roughness: this.state.get("roughness"),
    };
  }

  /**
   * Apply view options to state.
   * Called by render() after state is populated.
   * @param options - The provided options object for the view.
   */
  setViewerDefaults(options: ViewerOptions): void {
    // Update state with view-specific options
    // updateViewerState handles conversion from Vector3Tuple to THREE.Vector3
    this.state.updateViewerState(options);
  }

  /**
   * @deprecated Use state properties directly. Kept for backwards compatibility.
   */
  setDisplayDefaults(): void {
    // No-op: ViewerState now handles all defaults in its constructor
    // This method is kept only for API compatibility
  }

  dumpOptions(): void {
    this.state.dump();
  }

  // ---------------------------------------------------------------------------
  // Shape Tessellation & Decomposition
  // ---------------------------------------------------------------------------

  /**
   * Get or create the ShapeRenderer instance with current configuration.
   */
  private getShapeRenderer(): ShapeRenderer {
    const config = {
      cadWidth: this.state.get("cadWidth"),
      height: this.state.get("height"),
      edgeColor: this.state.get("edgeColor"),
      transparent: this.state.get("transparent"),
      defaultOpacity: this.state.get("defaultOpacity"),
      metalness: this.state.get("metalness"),
      roughness: this.state.get("roughness"),
      normalLen: this.state.get("normalLen"),
    };

    if (!this.shapeRenderer) {
      this.shapeRenderer = new ShapeRenderer(config);
    } else {
      this.shapeRenderer.updateConfig(config);
    }

    return this.shapeRenderer;
  }

  /**
   * Render the shapes of the CAD object.
   * @param shapes - The Shapes object.
   * @returns A nested THREE.Group object and navigation tree.
   */
  renderTessellatedShapes(shapes: Shapes): RenderResult {
    const renderer = this.getShapeRenderer();
    const result = renderer.render(shapes);

    // Update bbox if the renderer computed one
    if (renderer.bbox) {
      this.bbox = renderer.bbox;
    }

    return result;
  }

  // ---------------------------------------------------------------------------
  // Animation Control
  // ---------------------------------------------------------------------------

  /**
   * Add a position animation track (full 3D translation).
   * @param selector - path/id of group to be animated.
   * @param times - array of keyframe times.
   * @param positions - array of [x, y, z] position offsets.
   */
  addPositionTrack(
    selector: string,
    times: number[],
    positions: number[][],
  ): void {
    this.animation.addPositionTrack(
      selector,
      this.rendered.nestedGroup.groups[selector],
      times,
      positions,
    );
  }

  /**
   * Add a single-axis translation animation track.
   * @param selector - path/id of group to be animated.
   * @param axis - which axis to translate along ("x", "y", or "z").
   * @param times - array of keyframe times.
   * @param values - array of translation values along the axis.
   */
  addTranslationTrack(
    selector: string,
    axis: Axis,
    times: number[],
    values: number[],
  ): void {
    this.animation.addTranslationTrack(
      selector,
      this.rendered.nestedGroup.groups[selector],
      axis,
      times,
      values,
    );
  }

  /**
   * Add a quaternion rotation animation track.
   * @param selector - path/id of group to be animated.
   * @param times - array of keyframe times.
   * @param quaternions - array of [x, y, z, w] quaternion values.
   */
  addQuaternionTrack(
    selector: string,
    times: number[],
    quaternions: number[][],
  ): void {
    this.animation.addQuaternionTrack(
      selector,
      this.rendered.nestedGroup.groups[selector],
      times,
      quaternions,
    );
  }

  /**
   * Add a single-axis rotation animation track.
   * @param selector - path/id of group to be animated.
   * @param axis - which axis to rotate around ("x", "y", or "z").
   * @param times - array of keyframe times.
   * @param angles - array of rotation angles in degrees.
   */
  addRotationTrack(
    selector: string,
    axis: Axis,
    times: number[],
    angles: number[],
  ): void {
    this.animation.addRotationTrack(
      selector,
      this.rendered.nestedGroup.groups[selector],
      axis,
      times,
      angles,
    );
  }

  /**
   * Initialize the animation.
   * @param duration - overall duration of the animation.
   * @param speed - speed of the animation.
   * @param label - animation label.
   * @param repeat - whether to repeat the animation.
   */
  initAnimation(
    duration: number,
    speed: number,
    label: string = "A",
    repeat: boolean = true,
  ): void {
    if (this.animation == null || this.animation.tracks.length === 0) {
      logger.error("Animation does not have tracks");
      return;
    }
    logger.debug("Animation initialized");

    this.state.set("animationMode", label === "E" ? "explode" : "animation");
    this._animationStarted = false;
    this.clipAction = this.animation.animate(
      this.rendered.nestedGroup.rootGroup!,
      duration,
      speed,
      repeat,
    );
    // Reset animation slider to start
    this.state.set("animationSliderValue", 0);
    // Not playing yet: render on demand only (the loop starts with Play).
    this._setAnimationPlaying(false);
  }

  /**
   * Check whether animation object exists
   */
  hasAnimation(): boolean {
    return !!this.animation.clipAction;
  }

  /**
   * Clear the animation object and dispose dependent objects
   */
  clearAnimation(): void {
    if (this.animation) {
      deepDispose(this.animation);
    }
    this.state.set("animationMode", "none");
    this._animationStarted = false;
    this.setLoopReason("animation", false);
  }

  /**
   * Set the animation to a specific relative time (0-1).
   * Pauses the animation at that point.
   * @param fraction - relative time between 0 and 1.
   */
  setRelativeTime(fraction: number): void {
    if (fraction !== 0) {
      this._endMoves("animation");
      this._pauseGroupPoses("animation");
      this._animationStarted = true;
    }
    this.animation.setRelativeTime(fraction);
    this.state.set("animationSliderValue", fraction * 1000);
    // Setting a time pauses the animation: stop the loop and show the new pose.
    this._setAnimationPlaying(false);
  }

  /**
   * Get the current relative animation time (0-1).
   * @returns relative time between 0 and 1.
   */
  getRelativeTime(): number {
    return this.animation.getRelativeTime();
  }

  // ---------------------------------------------------------------------------
  // Render Loop & Scene Updates
  // ---------------------------------------------------------------------------

  /**
   * Creates ChangeNotification object if new value != old value and sends change notifications via viewer.notifyCallback.
   * @param changes - change information.
   * @param notify - whether to send notification or not.
   * @param force - send the changes even when they equal the last values.
   */
  checkChanges = (
    changes: Record<string, unknown>,
    notify: boolean = true,
    force: boolean = false,
  ): void => {
    const changed: Record<string, StateChange<unknown>> = {};
    Object.keys(changes).forEach((key) => {
      if (force || !isEqual(this.lastNotification[key], changes[key])) {
        const change = structuredClone(changes[key]);
        changed[key] = {
          new: change,
          // map undefined in lastNotification to null to enable JSON exchange
          old:
            this.lastNotification[key] == null
              ? null
              : structuredClone(this.lastNotification[key]),
        };
        this.lastNotification[key] = change;
      }
    });

    if (Object.keys(changed).includes("position")) {
      if (this.keepHighlight) {
        this.keepHighlight = false;
      } else {
        this.state.set("highlightedButton", null);
      }
    }

    if (notify && this.notifyCallback && Object.keys(changed).length) {
      this.notifyCallback(changed);
    }

    // Internal measurement backend: when not using an external (Python) backend,
    // answer a measurement selection locally from the mesh — mirroring the response
    // the Python backend would send via `handleBackendResponse`.
    if (
      Object.prototype.hasOwnProperty.call(changed, "selectedShapeIDs") &&
      this.state.get("externalMeasurementBackend") !== true
    ) {
      this.cadTools.answerMeasurement(changes["selectedShapeIDs"]);
    }
  };

  /**
   * Notifies the states by checking for changes and passing the states to the checkChanges method.
   */
  notifyStates = (): void => {
    this.checkChanges({ states: this.getStates() }, true);
  };

  /**
   * Render scene and update orientation marker
   * If no animation loop exists, this needs to be called manually after every camera/scene change
   * @param updateMarker - whether to update the orientation marker
   * @param notify - whether to send notification or not.
   */
  /**
   * Run `change` with the paints of the setters it calls held back, then paint
   * once: for a host that follows `render` with more setters (a zoom, the
   * theme, a resize), each of which would paint the whole scene again. The
   * final state is the same; on a large assembly each skipped paint is tens of
   * milliseconds. Nested calls paint once, when the outermost ends.
   * @param change - the calls to make.
   * @public
   */
  batchUpdates = <T>(change: () => T): T => {
    const suppressed = this._suppressUpdate;
    if (!suppressed) this._heldPaintNotifies = false;
    this._suppressUpdate = true;
    try {
      return change();
    } finally {
      this._suppressUpdate = suppressed;
      if (!suppressed) this.update(true, this._heldPaintNotifies);
    }
  };

  update = (updateMarker: boolean, notify: boolean = true): void => {
    if (!this.ready) return;
    // Batching guard: a run of state setters in render() suppresses their individual
    // paints; the single paint that follows the batch renders the final state once.
    if (this._suppressUpdate) {
      this._heldPaintNotifies ||= notify;
      return;
    }

    // Skip painting while Studio mode is mid-async-load: composer hasn't
    // been created yet, so a fall-through to renderer.render() would paint
    // the scene with CAD materials (Studio's material swap is also async).
    // Without this guard, any setter that calls update() — setCameraZoom,
    // setView, setExplode, setTool, etc. — would paint a CAD-materials
    // frame before Studio's first proper paint, which is visible as a
    // 0.5–1 sec CAD render before Studio takes over. Studio's tab
    // handler does its own update() at completion, which is when the
    // first painted frame should appear. State changes still propagate
    // synchronously and are picked up by that eventual paint.
    if (
      this.state.get("activeTab") === "studio" &&
      !this._studioManager.hasComposer
    ) {
      return;
    }

    if (this._externalGl) {
      this.renderer.resetState();
    }
    // When the composer is active, its RenderPass handles clearing;
    // skip manual clear to avoid double-clear artifacts.
    if (!this._studioManager.hasComposer) {
      this.renderer.clear();
    }

    // Before anything reads the groups' places (hover picking, the pick buffer).
    this._stepMoves();
    this._resumeGroupPoses();
    this._jointGizmos?.beforeRender();

    // Hover preselection (always-on for non-GDS models; gated internally on the
    // active drag and the GDS format).
    this.pickingController.handleHover();

    this.rendered.gridHelper.update(this.rendered.camera.getZoom());

    // Keep the id picker's clip state in sync, and mark its buffer stale ONLY on an
    // actual view/clip change — NOT every frame — so a still model under a moving
    // cursor triggers zero id-buffer re-renders (the hover read still happens each
    // move, but reuses the cached buffer). The pick material matches what is visually
    // clipped (live planes only when local clipping is on).
    if (this.idPicker !== null) {
      const cam = this.rendered.camera.getCamera();
      cam.updateMatrixWorld();
      // Detect any view change that moves where geometry projects on screen: both the
      // world matrix (move/rotate/pan, perspective dolly) AND the projection matrix —
      // the latter is essential because ORTHOGRAPHIC zoom (the default camera) changes
      // only `camera.zoom`/projectionMatrix, leaving matrixWorld untouched. Missing it
      // would leave the pick buffer stale at the pre-zoom scale.
      const e = cam.matrixWorld.elements;
      const pe = cam.projectionMatrix.elements;
      let camChanged =
        this._lastPickCam === null || this._lastPickProj === null;
      if (!camChanged) {
        for (let i = 0; i < 16; i++) {
          if (
            this._lastPickCam![i] !== e[i] ||
            this._lastPickProj![i] !== pe[i]
          ) {
            camChanged = true;
            break;
          }
        }
      }
      this._lastPickCam = e.slice();
      this._lastPickProj = pe.slice();
      // The context menu belongs to the view it was opened in: a camera move
      // (drag, wheel, view button, another input device) closes it.
      if (camChanged) this._contextMenu.close();

      const planes = this.renderer.localClippingEnabled
        ? this.rendered.clipping.clipPlanes
        : null;
      const intersection = this.state.get("clipIntersection") === true;
      const clipSig = clipSignature(planes, intersection);
      // A running animation/explode moves object transforms every frame (the cadence
      // diffs the camera only), so re-render the pick buffer while it plays.
      const animating =
        this.animation.clipAction?.isRunning() === true || this._moves !== null;
      if (clipSig !== this._lastClipSig) {
        // clip changed → re-sync the pick material (also marks the buffer stale)
        this.idPicker.setClippingPlanes(planes, intersection);
        this._lastClipSig = clipSig;
      } else if (camChanged || animating) {
        this.idPicker.setDirty();
      }
    }

    this.renderer.setViewport(
      0,
      0,
      this.state.get("cadWidth"),
      this.state.get("height"),
    );

    // Env background: render HDRI to 2D render target (fixed-FOV bgCamera)
    if (this._studioManager.isEnvBackgroundActive) {
      this._studioManager.updateEnvBackground(
        this.renderer,
        this.rendered.camera.getCamera(),
      );
    }

    // Bound the clip stencil/cap draw work to the on-screen, large-enough solids
    // (or gate it off entirely when the clip tab is inactive). Without this, a
    // large assembly zoomed out renders ~12000 stencil/cap draws/frame → GPU
    // watchdog → context loss on clip+rotate.
    this.rendered.clipping.cull(
      this.rendered.camera.getCamera(),
      this.state.get("cadWidth"),
      this.state.get("height"),
      this.renderer.localClippingEnabled,
    );

    // Render: use composer pipeline when available (AO + tone mapping + SMAA),
    // otherwise fall back to direct renderer.render().
    if (this._studioManager.hasComposer) {
      this._studioManager.render();
    } else {
      const scene = this.rendered.scene;
      const camera = this.rendered.camera.getCamera();
      const height = this.state.get("height");
      const outline = this._capOutlineDue(camera);
      // In a split, each side's strip gets its group, its clipping caps and
      // their outline (the outline pass composites onto the canvas, so the
      // scissor holds it to the strip).
      const split = this._drawSplitSides((x, width) => {
        this.renderer.setScissor(x, 0, width, height);
        this.renderer.setScissorTest(true);
        this.renderer.render(scene, camera);
        if (outline) this._drawCapOutline(camera);
      });
      if (split) {
        // Off again before the overlays: the measure tools and the
        // orientation marker draw over the whole view.
        this.renderer.setScissorTest(false);
      } else {
        this.renderer.render(scene, camera);
        if (outline) this._drawCapOutline(camera);
      }
    }
    this.cadTools.update();
    this._renderPivotMarker();

    this.rendered.directLight.position.copy(
      this.rendered.camera.getCamera().position,
    );

    if (
      this.lastBbox != null &&
      (this.lastBbox.needsUpdate ||
        this.bboxNeedsUpdate ||
        this._moves !== null)
    ) {
      console.debug("updated bbox");
      this.lastBbox.bbox.update();
      this.lastBbox.needsUpdate = false;
    }

    if (updateMarker) {
      this.renderer.clearDepth(); // ensure orientation Marker is at the top

      this.rendered.orientationMarker.update(
        this.rendered.camera
          .getPosition()
          .clone()
          .sub(this.rendered.controls.getTarget()),
        this.rendered.camera.getQuaternion(),
      );
      this.rendered.orientationMarker.render(this.renderer);
    }
    this.display.viewCube?.update(this.rendered.camera.getQuaternion());

    if (this.animation) {
      this.animation.update();
    }

    this.checkChanges(
      {
        zoom: this.rendered.camera.getZoom(),
        position: this.rendered.camera.getPosition().toArray(),
        quaternion: this.rendered.camera.getQuaternion().toArray(),
        target: this.rendered.controls.getTarget().toArray(),
      },
      notify,
    );

    // In shared/external WebGL mode, clean up renderer state before external
    // renderers/hooks (overlays, etc.) draw on the same context.
    if (this._externalGl) {
      this.renderer.resetState();
    }

    if (this.onAfterRender) {
      this.onAfterRender();
    }
  };

  /**
   * Start the animation loop
   */
  animate = (): void => {
    this._loopFrame = null;
    if (this.continueAnimation) {
      this._loopFrame = requestAnimationFrame(this.animate);
      this.rendered.controls.update();
      this.update(true, true);
    } else {
      console.debug("three-cad-viewer: Animation loop stopped");
    }
  };

  /**
   * Add or remove a reason for continuous rendering. The render loop runs while at
   * least one reason is set; otherwise the viewer renders on demand (camera changes
   * and explicit updates), so an idle viewer costs no CPU/GPU time.
   * @param reason - why continuous rendering is needed.
   * @param flag - whether the reason applies.
   */
  setLoopReason(reason: LoopReason, flag: boolean): void {
    if (flag) {
      this._loopReasons.add(reason);
    } else {
      this._loopReasons.delete(reason);
    }
    const run = this._loopReasons.size > 0;
    if (run !== this.hasAnimationLoop) this.toggleAnimationLoop(run);
  }

  /**
   * Switch the tools' claim on the render loop on or off: a measure or select tool
   * is on. The tools draw what changes under the user's hands (hover and selection
   * highlights, the measurement panel with its arrows), and used to keep the render
   * loop running for as long as one was on. A page left alone with a tool on then
   * drew the whole scene and read the id buffer back on every display frame (about
   * 300 ms of GPU time per second for a 300-part assembly, 30 % of a laptop GPU).
   * Now input and tool responses run the loop, and it stops
   * {@link TOOL_LOOP_LINGER_MS} after the last of them.
   * @param active - whether a tool is on.
   */
  setToolActive(active: boolean): void {
    if (active !== this._toolActive) {
      this._toolActive = active;
      for (const type of TOOL_INPUT_EVENTS) {
        if (active) {
          document.addEventListener(type, this._keepToolLoop, {
            capture: true,
            passive: true,
          });
        } else {
          document.removeEventListener(type, this._keepToolLoop, {
            capture: true,
          });
        }
      }
    }
    if (active) {
      this._keepToolLoop();
    } else {
      this._endToolLoop();
    }
  }

  /** Input or a tool response while a tool is on: run the loop a while longer. */
  private _keepToolLoop = (): void => {
    if (!this._toolActive) return;
    this.setLoopReason("tool", true);
    if (this._toolLoopTimer !== null) clearTimeout(this._toolLoopTimer);
    this._toolLoopTimer = setTimeout(this._endToolLoop, TOOL_LOOP_LINGER_MS);
  };

  private _endToolLoop = (): void => {
    if (this._toolLoopTimer !== null) clearTimeout(this._toolLoopTimer);
    this._toolLoopTimer = null;
    this.setLoopReason("tool", false);
  };

  /**
   * Run the render loop only while the animation plays. When it stops (pause,
   * stop, slider), render once so the final pose is shown.
   */
  private _setAnimationPlaying(playing: boolean): void {
    if (playing) {
      // Resume without jumping ahead by the time spent paused.
      this.animation.resetClock();
    }
    this.setLoopReason("animation", playing);
    if (!playing && this._rendered !== null) {
      this.animation.apply();
      this.update(true, false);
    }
  }

  /**
   * Start or stop the render loop directly. Prefer {@link setLoopReason}, which keeps
   * the loop running while any other reason still needs it.
   * @param flag - whether the render loop should run.
   */
  toggleAnimationLoop(flag: boolean): void {
    if (flag) {
      this.continueAnimation = true;
      this.hasAnimationLoop = true;
      this.rendered.controls.removeChangeListener();
      console.debug("three-cad-viewer: Change listener removed");
      // A loop stopped and started again within one frame still has its frame
      // pending, and continues with it. Starting another would draw every frame
      // twice for as long as the loop runs.
      if (this._loopFrame === null) this.animate();
      console.debug("three-cad-viewer: Animation loop started");
    } else {
      if (this.hasAnimationLoop) {
        console.debug("three-cad-viewer: Turning animation loop off");
      }
      this.continueAnimation = false;
      this.hasAnimationLoop = false;
      this.rendered.controls.addChangeListener(() => this.update(true, true));
      console.debug("three-cad-viewer: Change listener registered");

      // ensure last animation cycle has finished
      setTimeout(() => this.update(true, true), 50);
    }
  }

  /**
   * Whether this frame draws the outline of the clip caps (Clip tab active only).
   * Not while the camera moves (drag, wheel, damping, preset views): the outline
   * pass renders faces and caps a second time, so it is drawn once the camera has
   * been still for {@link CAP_OUTLINE_SETTLE_MS}. Asked once per frame, since it
   * notes the camera; a split frame draws the outline once per side.
   */
  private _capOutlineDue(camera: THREE.Camera): boolean {
    const clipping = this.rendered.clipping;
    if (!this.renderer.localClippingEnabled || !clipping.hasCaps) return false;
    if (this._cameraMovedSinceLastOutline(camera)) {
      this._scheduleCapOutline();
      return false;
    }
    return true;
  }

  /** Draw the cap outline as seen from `camera` over the frame. */
  private _drawCapOutline(camera: THREE.Camera): void {
    const clipping = this.rendered.clipping;
    if (this._capOutline === null) this._capOutline = new CapOutlinePass();
    const blackEdges = this.state.get("blackEdges") === true;
    this._capOutline.render(this.renderer, this.rendered.scene, camera, {
      planes: clipping.clipPlanes,
      intersection: this.state.get("clipIntersection") === true,
      occlude: this.state.get("transparent") !== true,
      color: blackEdges ? 0x000000 : this.state.get("edgeColor"),
      setCapIdPass: clipping.setCapIdPass,
    });
  }

  /** Whether the camera's world or projection matrix changed since the last call. */
  private _cameraMovedSinceLastOutline(camera: THREE.Camera): boolean {
    const now = [
      ...camera.matrixWorld.elements,
      ...camera.projectionMatrix.elements,
    ];
    const last = this._capOutlineCamera;
    const moved =
      last.length !== now.length || now.some((value, i) => value !== last[i]);
    this._capOutlineCamera = now;
    return moved;
  }

  /** Redraw once the camera has settled, so the skipped outline appears. */
  private _scheduleCapOutline(): void {
    if (this._capOutlineSettle !== null) clearTimeout(this._capOutlineSettle);
    this._capOutlineSettle = setTimeout(() => {
      this._capOutlineSettle = null;
      if (this.ready) this.update(true, false);
    }, CAP_OUTLINE_SETTLE_MS);
  }

  /** Cancel a pending outline redraw. */
  private _cancelCapOutline(): void {
    if (this._capOutlineSettle !== null) clearTimeout(this._capOutlineSettle);
    this._capOutlineSettle = null;
    this._capOutlineCamera = [];
  }

  // ---------------------------------------------------------------------------
  // Cleanup & Disposal
  // ---------------------------------------------------------------------------

  /**
   * Remove all assets and event handlers. Call when done with the viewer.
   *
   * This disposes:
   * - WebGL renderer and context
   * - All Three.js objects (geometries, materials, textures)
   * - Event listeners
   * - CAD tools and id picker
   *
   * After calling dispose(), the viewer instance should not be used.
   *
   * @public
   */
  dispose(): void {
    this.setSpaceMouse(false);
    this.setToolActive(false);
    this._contextMenu.dispose();
    this._splitDivider?.dispose();
    this._splitDivider = null;
    this._split = null;
    this.clear();
    this._flushDisposeLater();

    this._capOutline?.dispose();
    this._capOutline = null;

    // Remove all picking listeners (they hold a strong ref to this Viewer via the
    // controller's arrow-field handlers; in external-canvas mode the caller owns the
    // canvas, so not removing them would leak the disposed Viewer).
    this.pickingController.dispose();

    // dispose studio resources (composer, floor, env, shadows — must be before renderer)
    this._studioManager.dispose();
    // dispose renderer
    this.renderer.renderLists.dispose();
    this.renderer.dispose();
    // Skip context loss for externally provided WebGL contexts
    if (
      !this._externalGl &&
      typeof this.renderer.forceContextLoss === "function"
    ) {
      this.renderer.forceContextLoss();
    }
    console.debug("three-cad-viewer: WebGL context disposed");

    this.materialSettings = null;
    this.compactTree = null;
    deepDispose(this.cadTools);
    this.clipAction = null;
    this.lastNotification = {};
    this.clipNormal0 = null;
    this.clipNormal1 = null;
    this.clipNormal2 = null;
    this.renderOptions = null;
    this.tree = null;
    // Info is owned by Display
    this.bbox = null;
    this._stencilCSize = 0;
    this._treeNeedsRebuild = false;

    // Flush any pending deferred disposals
    for (const obj of this._pendingDisposal) {
      deepDispose(obj);
    }
    this._pendingDisposal = [];

    this.keymap = null;
  }

  /**
   * Dispose `trees` once the next model has been painted: a host clears and
   * renders in one task (ocp-viewer-core's showViewer), so a timeout runs
   * after the new model's first paint, which takes the old materials'
   * programs over; disposing the old ones then deletes none. A clear with
   * no model after it disposes them just as soon.
   */
  private _disposeAfterPaint(
    ...trees: Parameters<typeof deepDispose>[0][]
  ): void {
    this._disposeLater.push(...trees);
    if (this._disposeTimer === null) {
      this._disposeTimer = setTimeout(() => this._flushDisposeLater(), 0);
    }
  }

  private _flushDisposeLater(): void {
    if (this._disposeTimer !== null) clearTimeout(this._disposeTimer);
    this._disposeTimer = null;
    const trees = this._disposeLater;
    this._disposeLater = [];
    for (const tree of trees) deepDispose(tree);
  }

  /**
   * Clear the current CAD view without disposing the renderer.
   *
   * Use this to remove shapes before rendering new ones.
   * The viewer remains usable after clear().
   *
   * @public
   */
  clear(): void {
    this._cancelCapOutline();
    // Its entries name parts of the model that goes away
    this._contextMenu.close();
    if (this._rendered) {
      // Drop selection state + hover cache + status line — a PickedComponent may hold
      // a HighlightController / ObjectGroup that this clear() disposes; a stale
      // hover-release would otherwise touch a disposed controller on the next pick.
      this.pickingController.reset();
      this._hiddenUndo = [];
      // Hide the topo filter (+ detach its shortcuts) for a clean cleared canvas.
      this.display.shapeFilterDropDownMenu.show(false);

      // The loop's groups go with the model; the host hears of it last, once
      // the viewer is cleared.
      const moves = this._moves;
      this._clearMoves();
      // Poses, the collision index and its tint belong to the model's groups:
      // they go with them (no restore, the groups are disposed). The host
      // poses the next model itself.
      this._poses = null;
      this._posesPause = null;
      this._collisions = null;
      // The gizmos name joints of the model that goes; the host sets them
      // again with the next model's pose.
      this._jointGizmos?.dispose();
      this._jointGizmos = null;
      this._collisionTint.clear();
      this._collisionLines = null;

      // stop animation (a tool that stays on starts it again with the next input)
      this._loopReasons.clear();
      if (this._toolLoopTimer !== null) clearTimeout(this._toolLoopTimer);
      this._toolLoopTimer = null;
      this.hasAnimationLoop = false;
      this.continueAnimation = false;

      // remove change listener if exists
      this._rendered.controls.removeChangeListener();
      console.debug("three-cad-viewer: Change listener removed");

      this.hasAnimationLoop = false;
      this.state.set("animationMode", "none");

      if (this.animation != null) {
        deepDispose(this.animation);
      }

      // Reset zscale state
      if (this.shapes?.format === "GDS") {
        this.state.set("zscaleActive", false);
      }

      // Reset to tree tab for next render.
      // IMPORTANT: This fires the activeTab subscription synchronously,
      // which calls switchToTab("tree", oldTab). If oldTab was "studio",
      // leaveStudioMode() runs here, while _rendered and scene are still valid.
      // Do NOT move this after deepDispose(scene).
      this.state.set("activeTab", "tree");

      // Outer-cycle boundary: drop Material Editor deltas that were just
      // saved by the switchToTab("tree", "studio") path above. Those deltas
      // are meant to survive mid-cycle tab switches within one scene, not a
      // full scene re-render. See Display.clearMaterialEditorSession.
      this.display.clearMaterialEditorSession();

      // clear render canvas
      this.renderer.clear();

      // deselect measurement tools
      if (this.cadTools) {
        this.cadTools.disable();
        const currentTool = this.state.get("activeTool");
        if (currentTool != null) {
          this.state.set("activeTool", null);
          this.display.setTool(currentTool, false);
        }
      }

      // dispose all rendered state objects. The model's scene and its
      // clipping caps after the next paint (`_disposeAfterPaint`): their
      // materials are the last users of their shader programs, which three.js
      // deletes with them, and the next model would compile the same programs
      // again (on a 900-part assembly about a third of a version step).
      this._disposeAfterPaint(
        this._rendered.scene,
        this._rendered.clipping,
        this._rendered.gridHelper,
      );
      deepDispose(this._rendered.camera);
      deepDispose(this._rendered.controls);
      deepDispose(this._rendered.treeview);
      // The orientation marker owns its own THREE.Scene (cones, labels, sphere,
      // axes), not part of the main scene above, so it needs its own dispose —
      // without it every clear()/render() cycle left 8 geometries and 3 programs
      // behind on the GL (measured 2026-09-17, working-docs/leak-harness.html).
      // After the next paint, like the scene, so its programs carry over.
      this._disposeAfterPaint(this._rendered.orientationMarker);
      this._rendered.pivotMarker.dispose();
      this._dragActive = false;
      this._pivotMarkerDrawn = false;

      // clear tree view
      this.display.clearCadTree();

      // clear info
      deepDispose(this.info);

      if (this.idPicker !== null) {
        this.idPicker.dispose();
        this.idPicker = null;
      }

      // Reset the pick-buffer dirty cadence so the next model's first frame can't
      // skip a clip re-sync because its camera/clip signature happens to equal the
      // previous model's (a fresh IdPicker starts with null clip planes).
      this._lastClipSig = "";
      this._lastPickCam = null;
      this._lastPickProj = null;

      this._rendered = null;
      this.ready = false;
      moves?.options.onStop?.("model");
    }

    if (this.shapes != null) {
      // Shapes is data (not THREE.js objects), setting to null allows GC
      this.shapes = null;
    }

    if (this.compactNestedGroup != null) {
      this._disposeAfterPaint(this.compactNestedGroup);
      this.compactNestedGroup = null;
    }

    // Reset scene-derived fields so the next render() recomputes them
    // from the new geometry. Without this, reuse (clear() + render())
    // re-uses stale values from the previous scene, producing wrong
    // camera framing and stale bookkeeping.
    this.bbox = null;
    this.bb_max = 0;
    this.bb_radius = 0;
    this.lastBbox = null;
    this.materialSettings = null;
    this.renderOptions = null;
    this.tree = null;
    this.compactTree = null;
  }

  // ---------------------------------------------------------------------------
  // Scene Rendering & Tree Management
  // ---------------------------------------------------------------------------

  /**
   * Get the color of a node from its path
   * @param path - path of the CAD object
   */
  getNodeColor = (path: string): string | null => {
    // Use _rendered directly since this may be called during initial render
    // before _rendered is fully set up
    if (!this._rendered) {
      return null;
    }
    const group = this._rendered.nestedGroup.groups["/" + path];
    if (group instanceof ObjectGroup) {
      if (group.front) {
        return "#" + group.front.material.color.getHexString();
      }
      if (group.originalColor) {
        return "#" + group.originalColor.getHexString();
      }
    }
    return null;
  };

  /**
   * Build nestedGroup and treeview for initial render.
   * @param scene - The scene to add the group to
   * @returns The nestedGroup and treeview
   */
  private buildInitialGroup(scene: THREE.Scene): {
    nestedGroup: NestedGroup;
    treeview: TreeView;
  } {
    const timer = new Timer("buildInitialGroup", this.state.get("timeit"));

    this.setRenderDefaults(this.renderOptions!);
    const result = this.renderTessellatedShapes(this.shapes!);
    const nestedGroup = result.group;

    this.compactNestedGroup = result.group;
    this.compactTree = result.tree;

    // Configure the nested group
    nestedGroup.setTransparent(this.state.get("transparent"));
    nestedGroup.setBlackEdges(this.state.get("blackEdges"));
    nestedGroup.setMetalness(this.state.get("metalness"));
    nestedGroup.setRoughness(this.state.get("roughness"));
    nestedGroup.setPolygonOffset(2);
    this._ghostSeeThrough(Object.values(nestedGroup.groups));

    timer.split("rendered compact shapes");

    this.tree = this.compactTree;
    scene.children[0] = nestedGroup.rootGroup!;
    timer.split("added shapes to scene");

    if (!this.tree) {
      throw new Error("Tree not initialized");
    }
    const treeview = new TreeView(
      this.tree,
      this.display.cadTreeScrollContainer,
      this.setObject,
      this.handlePick,
      this.update,
      this.notifyStates,
      this.getNodeColor,
      this.state.get("theme"),
      this.state.get("newTreeBehavior"),
      false,
      this.handleTreeHover,
      this.openTreeContextMenu,
    );

    this.display.clearCadTree();
    const t = treeview.create();
    timer.split("created tree");

    this.display.addCadTree(t);
    treeview.render();
    timer.split("rendered tree");
    timer.stop();

    return { nestedGroup, treeview };
  }

  /**
   * Set the active sidebar tab.
   * @param tabName - Tab name: "tree", "material", "zebra", or "studio".
   *   "clip", the tab that became the Sections tool, lands on "tree": the cuts
   *   show on any tab, and the tool is opened by its button.
   * @param notify - whether to send notification or not.
   */
  setActiveTab(tabName: ActiveTab | "clip", notify: boolean = true): void {
    this.state.set("activeTab", tabName === "clip" ? "tree" : tabName, notify);
  }

  toggleTab(disable: boolean): void {
    const timer = new Timer("toggleTab", this.state.get("timeit"));
    this.setActiveTab("tree", false);
    timer.split("collapse tree");
    switch (this.state.get("collapse")) {
      case CollapseState.COLLAPSED:
        this.rendered.treeview.collapseAll();
        break;
      case CollapseState.ROOT:
        this.rendered.treeview.openLevel(1);
        break;
      case CollapseState.EXPANDED:
        this.rendered.treeview.expandAll();
        break;
      case CollapseState.LEAVES:
        this.rendered.treeview.openLevel(-1);
        break;
      default:
        break;
    }
    this.checkChanges({ states: this.getStates() }, true);
    timer.split("notify state changes");
    timer.stop();
    this.display.toggleClippingTab(!disable);
  }

  /**
   * Render a CAD object and build the navigation tree.
   *
   * This is the main entry point for displaying CAD geometry. It:
   * - Creates the Three.js scene with lights, camera, and controls
   * - Tessellates and renders the shape geometry
   * - Builds the navigation tree UI
   * - Sets up clipping planes and helpers
   *
   * @param shapes - the Shapes object representing the tessellated CAD object
   * @param renderOptions - the render options (edge color, opacity, etc.)
   * @param viewerOptions - the viewer options (camera position, clipping, etc.)
   * @public
   */
  render(
    shapes: Shapes,
    renderOptions: RenderOptions,
    viewerOptions: ViewerOptions,
  ): void {
    // A new model invalidates any active tool + its selection (they reference the
    // outgoing scene), so disable it as the first step — independent of whether the
    // client called clear() first. Idempotent: a no-op when no tool is active (e.g.
    // clear() already ran → cadTools.disable() no-ops on a null enabledTool, and the
    // activeTool guard skips setTool). The incremental addPart/updatePart/removePart
    // API does NOT go through render(), so incremental edits keep their active tool.
    if (this.cadTools) {
      this.cadTools.disable();
      const currentTool = this.state.get("activeTool");
      if (currentTool != null) {
        this.state.set("activeTool", null);
        this.display.setTool(currentTool, false);
      }
    }

    // New model: the old ObjectGroups (and their ZebraTools) are gone, so the
    // once-per-model zebra settings push must run again on the next activation.
    this._zebraSettingsApplied = false;

    // Decode instanced/compressed format if detected
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if (isInstancedFormat(shapes as any)) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      shapes = decodeInstancedFormat(shapes as any);
    }
    // Decode any remaining inline base64 buffers (e.g., edge/vertex-only objects)
    decodeInlineBuffers(shapes);
    this.shapes = shapes;
    this.renderOptions = renderOptions;
    this.setViewerDefaults(viewerOptions);

    // Backward compat: studioOptions on shapes root is deprecated
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((shapes as any).studioOptions) {
      logger.warn(
        "shapes.studioOptions is deprecated — pass studio settings in viewerOptions instead",
      );
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      this.state.updateStudioState((shapes as any).studioOptions);
    }

    this.animation.cleanBackup();

    const timer = new Timer("viewer", this.state.get("timeit"));

    const scene = new THREE.Scene();

    //
    // add shapes and cad tree
    //

    const { nestedGroup, treeview } = this.buildInitialGroup(scene);
    timer.split("scene and tree done");

    if (!this.bbox) {
      this.bbox = nestedGroup.boundingBox();
    }
    const center = new THREE.Vector3();
    this.bbox.getCenter(center);
    this.bb_max = this.bbox.max_dist_from_center();
    this.bb_radius = Math.max(
      this.bbox.boundingSphere().radius,
      center.length(),
    );
    timer.split("bounding box");

    //
    // create cameras
    //
    const camera = new Camera(
      this.state.get("cadWidth"),
      this.state.get("height"),
      this.bb_radius,
      viewerOptions.target ?? this.bbox.center(),
      this.state.get("ortho"),
      viewerOptions.up ?? this.state.get("up"),
    );

    //
    // build mouse/touch controls
    //
    const controls = new Controls(
      this.state.get("control"),
      camera.getCamera(),
      new THREE.Vector3(...(viewerOptions.target ?? this.bbox.center())),
      this.renderer.domElement,
      this.state.get("rotateSpeed"),
      this.state.get("zoomSpeed"),
      this.state.get("panSpeed"),
      this.state.get("holroyd"),
    );
    // No keyboard controls: OrbitControls only listens to keys after
    // listenToKeyEvents(), and CADTrackballControls removes TrackballControls' keys.

    controls.setCursorPivot(this.state.get("cursorPivot"), this._pickPivot);
    controls.setZoomToCursor(this.state.get("zoomToCursor"));
    controls.addDragListeners(this._onDragStart, this._onDragEnd);
    this.display.showCameraTargetHelp(!this.state.get("cursorPivot"));

    // ensure panning works for screen coordinates (only exists on OrbitControls)
    if ("screenSpacePanning" in controls.controls) {
      controls.controls.screenSpacePanning = true;
    }

    //
    // add lights
    //

    const ambientLight = new THREE.AmbientLight(
      0xffffff,
      scaleLight(this.state.get("ambientIntensity")),
    );
    scene.add(ambientLight);

    const directLight = new THREE.DirectionalLight(
      0xffffff,
      scaleLight(this.state.get("directIntensity")),
    );
    scene.add(directLight);

    //
    // add grid helpers
    //

    const gridHelper = new Grid({
      bbox: this.bbox,
      ticks: this.state.get("ticks"),
      gridFontSize: this.state.get("gridFontSize"),
      centerGrid: this.state.get("centerGrid"),
      axes0: this.state.get("axes0"),
      grid: [...this.state.get("grid")],
      flipY: viewerOptions.up === "Z",
      theme: this.state.get("theme"),
      cadWidth: this.state.get("cadWidth"),
      height: this.state.get("height"),
      maxAnisotropy: this.renderer.capabilities.getMaxAnisotropy(),
      ...(this.state.get("tools")
        ? {
            tickValueElement: this.display.tickValueElement,
            tickInfoElement: this.display.tickInfoElement,
          }
        : {}),
      getCamera: () => this._rendered?.camera.getCamera() ?? null,
      getAxes0: () => this.state?.get("axes0") ?? false,
    });
    gridHelper.computeGrid();

    scene.add(gridHelper);

    this.gridSize = gridHelper.size;

    //
    // add axes helper
    //

    const axesHelper = new AxesHelper(
      this.bbox.center(),
      this.gridSize / 2,
      2,
      this.state.get("cadWidth"),
      this.state.get("height"),
      this.state.get("axes0"),
      this.state.get("axes"),
      this.state.get("theme"),
    );
    scene.add(axesHelper);

    //
    // set up clipping planes and helpers
    //
    const cSize =
      1.1 *
      Math.max(
        Math.abs(this.bbox.min.length()),
        Math.abs(this.bbox.max.length()),
      );
    this._stencilCSize = cSize;
    const clipping = new Clipping(
      this.bbox.center(),
      2 * cSize,
      nestedGroup,
      {
        onNormalChange: (index, normalArray) =>
          this.display.setNormalLabel(index, normalArray),
      },
      this.state.get("theme"),
    );

    scene.add(clipping);

    // Add studio floor group to scene (hidden by default, shown in enterStudioMode)
    scene.add(this._studioManager.floor.group);

    // Dimensions, labels and highlights the host sent with the model; the
    // maker is kept for `setAnnotations`, which replaces them alone.
    const radius = this.bb_radius;
    this._makeAnnotations = (data) =>
      createAnnotations(
        data,
        center,
        radius,
        {
          planes: clipping.clipPlanes,
          intersection: () => this.state.get("clipIntersection") === true,
        },
        nestedGroup.groups,
        () => this._annotationKeepOutRects(),
        () => this._annotationValues,
        () => {
          if (this._rendered) this.update(true, false);
        },
      );
    const annotations = this._makeAnnotations(shapes.annotations);
    if (annotations !== null) scene.add(annotations);

    // Theme is already resolved ("light" or "dark") by ViewerState constructor
    const theme = this.state.get("theme");

    //
    // set up the orientation marker
    //

    this.display.viewCube?.setUpMode(camera.up);

    const orientationMarker = new OrientationMarker(
      80,
      80,
      camera.getCamera(),
      theme,
    );
    orientationMarker.create();

    const pivotMarker = new PivotMarker();

    //
    // Assemble rendered state
    //
    this._rendered = {
      scene,
      camera,
      controls,
      nestedGroup,
      gridHelper,
      axesHelper,
      clipping,
      treeview,
      orientationMarker,
      pivotMarker,
      ambientLight,
      directLight,
    };

    // GPU id-based picker over the compact registry. Attached to the live scene +
    // camera; sized to the canvas. Re-rendered lazily and clip-synced in update().
    this.idPicker = new IdPicker(this.renderer, nestedGroup.registry);
    this.idPicker.attach(scene, camera);
    this.idPicker.drawSides = (draw) => this._drawSplitSides(draw);
    this.idPicker.setSize(this.state.get("cadWidth"), this.state.get("height"));
    // Scale the pick depth bias to the scene so it stays a small constant world
    // distance (independent of the camera near/far spread — see IdPicker.setSceneRadius).
    this.idPicker.setSceneRadius(this.bb_radius);

    // Now that rendered state exists, configure camera position
    if (viewerOptions.position == null && viewerOptions.quaternion == null) {
      this.presetCamera("iso", this.state.get("zoom"));
      this.state.set("highlightedButton", "iso");
    } else if (viewerOptions.position != null) {
      this.setCamera(
        false,
        new THREE.Vector3(...viewerOptions.position),
        viewerOptions.quaternion
          ? new THREE.Quaternion(...viewerOptions.quaternion)
          : null,
        this.state.get("zoom"),
      );
      if (viewerOptions.quaternion == null) {
        camera.lookAtTarget();
      }
    } else {
      this.display.addInfoHtml(
        `<b>${escapeHtml(this.display.t("info.quaternionNeedsPosition"))}</b>`,
      );
      this.presetCamera("iso", this.state.get("zoom"));
    }
    controls.update();

    // Save the new state again
    controls.saveState();

    this.setAmbientLight(this.state.get("ambientIntensity"));
    this.setDirectLight(this.state.get("directIntensity"));

    this.display.setSliderLimits(this.gridSize / 2);
    this.display.syncClipSlidersFromState();

    // Clip slider/normal values (applied later, after ready=true).
    //
    // The viewer is a PURE function of the input — a caller-provided value wins,
    // and anything not provided resets to its default. ALL clip policy (the "same
    // model → keep, new model → reset" decision, roundtrip persistence) lives in the
    // embedder, which forwards the full clip state when it wants it kept (it has the
    // viewer's current clip via status()). Per field:
    //   - slider not provided        → gridSize/2 (fully open)
    //   - normal not provided        → the default axis-aligned plane
    //   - intersection/planes/caps   → false (handled in the setters below)
    const mid = this.gridSize / 2;
    const resolveSlider = (passed: number | undefined): number =>
      passed != null ? passed : mid;
    const clipSlider0 = resolveSlider(viewerOptions.clipSlider0);
    const clipSlider1 = resolveSlider(viewerOptions.clipSlider1);
    const clipSlider2 = resolveSlider(viewerOptions.clipSlider2);

    nestedGroup.setClipPlanes(clipping.clipPlanes);

    // Off until the section planes see a plane that cuts (SectionPlanes).
    this.setLocalClipping(false);

    clipping.setVisible(false);

    this.toggleTab(false);

    //
    // update UI elements
    //

    this.display.updateUI();
    timer.split("ui updated");
    this.display.autoCollapse();

    timer.split("stencil done");
    //
    // show the rendering
    //

    this.toggleAnimationLoop(this.hasAnimationLoop);

    this.ready = true;

    if (!this.state.get("tools")) {
      this.display.showToolsPanel(false);
      this.rendered.orientationMarker.setVisible(false);
      this.display.viewCube?.setVisible(false);
    }

    // New model: reset the topo filter to "All" and show it for B-rep. The filter is
    // independent of the active tool (hover preselection is always-on for B-rep);
    // updateShapeFilter gates visibility on the tools panel being open + non-GDS.
    // No notification of its own: the notification of all settings below reports it.
    this.setShapeFilter("none", false);
    this.display.updateShapeFilter();

    // Apply clip settings AFTER ready=true (clip setters check this.ready).
    //
    // Pure resolve (same as the sliders): a caller-provided normal wins, otherwise
    // the default axis-aligned plane (matching the Clipping subsystem's
    // DEFAULT_NORMALS).
    //
    // Always passing a non-null normal means setClipNormal also handles the
    // slider write (it calls setClipSlider internally), so no separate
    // setClipSlider follow-up is needed here.
    const resolveNormal = (
      passed: Vector3Tuple | undefined | null,
      defaultTuple: Vector3Tuple,
      // Only a real [x,y,z] tuple is a valid normal; anything else (null, undefined,
      // or a malformed non-array forwarded by an embedder) falls back to the default.
    ): Vector3Tuple => (Array.isArray(passed) ? passed : defaultTuple);
    const clipNormal0 = resolveNormal(viewerOptions.clipNormal0, [-1, 0, 0]);
    const clipNormal1 = resolveNormal(viewerOptions.clipNormal1, [0, -1, 0]);
    const clipNormal2 = resolveNormal(viewerOptions.clipNormal2, [0, 0, -1]);
    // Tier-1 clip-init batch: each of these setters assigns clip planes to ~5k
    // materials (setting needsUpdate) and then paints. Suppress their individual
    // paints — the state they set is identical regardless of paint count, and the
    // initial paint below renders the final state once (processing needsUpdate a
    // single time instead of ~6). Behavior-identical; only redundant paints removed.
    const suppressed = this._suppressUpdate;
    this._suppressUpdate = true;
    try {
      this.setClipNormal(0, clipNormal0, clipSlider0, true);
      this.setClipNormal(1, clipNormal1, clipSlider1, true);
      this.setClipNormal(2, clipNormal2, clipSlider2, true);
      this.setClipIntersection(viewerOptions.clipIntersection ?? false, true);
      this.setClipObjectColorCaps(
        viewerOptions.clipObjectColors ?? false,
        true,
      );
      this.setClipPlaneHelpers(viewerOptions.clipPlaneHelpers ?? false, true);
    } finally {
      this._suppressUpdate = suppressed;
    }

    this.display.showReadyMessage(version, this.state.get("control"), {
      holroyd: this.state.get("holroyd"),
      cursorPivot: this.state.get("cursorPivot"),
      zoomToCursor: this.state.get("zoomToCursor"),
    });
    timer.split("show done");

    // Notify computed values and all config defaults
    if (this.notifyCallback) {
      this.notifyCallback({
        // Computed values from controls/camera
        target: { old: null, new: toVector3Tuple(controls.target.toArray()) },
        target0: { old: null, new: toVector3Tuple(controls.target0.toArray()) },
        position: {
          old: null,
          new: this.rendered.camera.getPosition().toArray(),
        },
        quaternion: {
          old: null,
          new: this.rendered.camera.getQuaternion().toArray(),
        },
        zoom: { old: null, new: this.rendered.camera.getZoom() },
        // All config values from state
        ...this.state.getAllNotifiable(),
      });
    }
    timer.split("notification done");

    // Initial paint and tab-landing logic.
    //
    // viewerOptions.tab can request a non-tree tab as the landing
    // tab. To avoid a CAD-mode → target-tab flicker, we skip the default
    // CAD update() in that case and let the activeTab subscription's
    // switchToTab handler paint the right content (or, for studio, show
    // the spinner over a blank canvas while async setup runs).
    const targetTab = viewerOptions.tab ?? "tree";
    if (targetTab === "tree" || targetTab === "clip") {
      this.update(true, false);
    } else {
      // setActiveTab fires the subscription synchronously; switchToTab
      // either paints (clip / zebra / material) or initiates Studio's
      // async load (showing the spinner). The first painted frame the
      // user sees is the target tab, not CAD.
      this.setActiveTab(targetTab);
    }
    timer.split("initial paint (this.update)");
    treeview.update();
    this.display.setTheme(this.state.get("theme"));
    timer.split("treeview + theme");

    // Zebra init is DEFERRED to first activation (enableZebraTool). Applying the
    // settings here forced a ZebraTool + CanvasTexture to be built for every
    // ObjectGroup at load — hundreds of ms on large models — even though zebra mode
    // is off and no zebra material is applied until the tool is entered. The values
    // already live in state; enableZebraTool(true) pushes them to the (lazily
    // created) ZebraTools before applying, so non-default settings are preserved.

    timer.split("update done");
    timer.stop();
  }

  // ---------------------------------------------------------------------------
  // Camera Controls
  // ---------------------------------------------------------------------------

  /**
   * Move the camera to a given location.
   * @param relative - flag whether the position is a relative (e.g. [1,1,1] for iso) or absolute point.
   * @param position - the camera position as THREE.Vector3
   * @param quaternion - the camera rotation expressed by a quaternion.
   * @param zoom - zoom value.
   * @param notify - whether to send notification or not.
   * @public
   */
  setCamera = (
    relative: boolean,
    position: THREE.Vector3,
    quaternion: THREE.Quaternion | null = null,
    zoom: number | null = null,
    notify: boolean = true,
  ): void => {
    this.rendered.camera.setupCamera(relative, position, quaternion, zoom);
    this.update(true, notify);
  };

  /**
   * Move the camera to one of the preset locations.
   * @param dir - can be "iso", "top", "bottom", "front", "rear", "left", "right"
   * @param zoom - zoom value
   * @param notify - whether to send notification or not.
   * @public
   */
  presetCamera = (
    dir: CameraDirection,
    zoom: number | null = null,
    notify: boolean = true,
  ): void => {
    this.rendered.camera.target = new THREE.Vector3(...this.bbox!.center());
    this.rendered.camera.presetCamera(dir, zoom);
    this.rendered.controls.setTarget(this.rendered.camera.target);
    this.update(true, notify);
  };

  /**
   * Move the camera to look at the model's centre from `direction`, as the
   * preset views do, keeping the up axis upright: e.g. [1, -1, 0] views a Z-up
   * model from its front-right edge, [1, -1, 1] is the iso view.
   * @param direction - from the centre towards the camera; need not be unit length.
   * @param zoom - zoom value; null keeps the current one.
   * @param notify - whether to send notification or not.
   * @public
   */
  setViewDirection = (
    direction: Vector3Tuple | THREE.Vector3,
    zoom: number | null = null,
    notify: boolean = true,
  ): void => {
    const dir = Array.isArray(direction)
      ? new THREE.Vector3(...direction)
      : direction.clone();
    if (!(dir.lengthSq() > 0)) {
      throw new Error("The view direction must not be zero");
    }
    this.rendered.camera.target = new THREE.Vector3(...this.bbox!.center());
    this.rendered.camera.viewFrom(dir, zoom);
    this.rendered.controls.setTarget(this.rendered.camera.target);
    this.update(true, notify);
  };

  /**
   * Get reset location value.
   * @returns target, position, quaternion, zoom as object.
   */
  getResetLocation = (): ResetLocation => {
    return this.rendered.controls.getResetLocation();
  };

  /**
   * Set reset location value.
   * @param target - camera target as 3 dim Array [x,y,z].
   * @param position - camera position as 3 dim Array [x,y,z].
   * @param quaternion - camera rotation as 4 dim quaternion array [x,y,z,w].
   * @param zoom - camera zoom value.
   * @param notify - whether to send notification or not.
   */
  setResetLocation = (
    target: Vector3Tuple,
    position: Vector3Tuple,
    quaternion: QuaternionTuple,
    zoom: number,
    notify: boolean = true,
  ): void => {
    const location = this.getResetLocation();
    this.rendered.controls.setResetLocation(
      new THREE.Vector3(...target),
      new THREE.Vector3(...position),
      new THREE.Quaternion(...quaternion),
      zoom,
    );
    if (notify && this.notifyCallback) {
      this.notifyCallback({
        target0: {
          old: toVector3Tuple(location.target0.toArray()),
          new: target,
        },
        position0: {
          old: toVector3Tuple(location.position0.toArray()),
          new: position,
        },
        quaternion0: {
          old: toQuaternionTuple(location.quaternion0.toArray()),
          new: quaternion,
        },
        zoom0: { old: location.zoom0, new: zoom },
      });
    }
  };

  // ---------------------------------------------------------------------------
  // Camera Type & Projection
  // ---------------------------------------------------------------------------

  /**
   * Get camera type.
   * @returns "ortho" or "perspective".
   */
  getCameraType(): string {
    return this.rendered.camera.ortho ? "ortho" : "perspective";
  }

  /**
   * Set camera mode to OrthographicCamera or PerspectiveCamera.
   * @param flag - true for orthographic, false for perspective
   * @param notify - whether to send notification or not.
   * @public
   */
  switchCamera(flag: boolean, notify: boolean = true): void {
    this.state.set("ortho", flag, notify);
    this.rendered.camera.switchCamera(flag);
    this.rendered.controls.setCamera(this.rendered.camera.getCamera());

    // Update composer camera after the actual swap (not in the ortho
    // subscriber, which fires before the camera switches)
    this._studioManager.setCamera(this.rendered.camera.getCamera());

    this.rendered.gridHelper.scaleLabels();
    this.rendered.gridHelper.update(this.rendered.camera.getZoom(), true);

    this.update(true);
  }

  /**
   * Recenter camera on the bounding box center of all objects.
   * @param notify - whether to send notification or not.
   */
  recenterCamera(notify: boolean = true): void {
    const target = new THREE.Vector3(...this.bbox!.center());
    this.setCameraTarget(target);
    this.update(true, notify);
  }

  /**
   * Centers the camera view on all visible objects in the scene.
   * Calculates a bounding box that encompasses all visible ObjectGroup instances
   * and sets the camera target to the center of that bounding box.
   *
   * @param notify - Whether to notify listeners of the camera update
   */
  centerVisibleObjects(notify: boolean = true): void {
    const bbox = this._visibleBox();
    const target = new THREE.Vector3(...bbox.center());
    this.setCameraTarget(target);
    this.update(true, notify);
  }

  /**
   * Reset zoom to 1.0.
   * @public
   */
  resize = (): void => {
    this.rendered.camera.changeDimensions(
      this.bb_radius,
      this.state.get("cadWidth"),
      this.state.get("height"),
    );
    this.rendered.camera.setZoom(1.0);
    this.rendered.camera.updateProjectionMatrix();
    this.update(true);
  };

  /**
   * Reset the view to the initial camera and controls settings.
   * @public
   */
  reset = (): void => {
    this.rendered.camera.changeDimensions(
      this.bb_radius,
      this.state.get("cadWidth"),
      this.state.get("height"),
    );
    this.rendered.controls.reset();
    this.update(true);
  };

  /**
   * Enable/disable local clipping
   * @param flag - whether to enable local clipping
   */
  setLocalClipping(flag: boolean): void {
    this.renderer.localClippingEnabled = flag;
    this.update(this.updateMarker);
  }

  // ---------------------------------------------------------------------------
  // Object Visibility & Bounding Box
  // ---------------------------------------------------------------------------

  /**
   * Sets the visibility state of an object in the viewer.
   *
   * @param path - The path of the object.
   * @param state - The visibility state (0 or 1).
   * @param iconNumber - The icon number.
   * @param notify - Whether to notify the changes.
   * @param update - Whether to update the view.
   */
  setObject = (
    path: string,
    state: number,
    iconNumber: number,
    notify: boolean = true,
    update: boolean = true,
  ): void => {
    const objectGroup = this.rendered.nestedGroup.groups[path];
    if (objectGroup != null && objectGroup instanceof ObjectGroup) {
      if (iconNumber === 0) {
        objectGroup.setShapeVisible(state === 1);
        // When re-showing while clip-tab is active, re-apply the clip-mode
        // back-visibility for this object. setShapeVisible's show-path
        // doesn't touch back when !renderback (clip-tab owns it), so a
        // previously-hidden object would otherwise come back with front
        // visible but back still hidden — looking hollow under clipping.
        if (state === 1 && this.rendered.nestedGroup.backVisible) {
          objectGroup.setBackVisible(true);
        }
      } else {
        objectGroup.setEdgesVisible(state === 1);
      }
      // A visibility change alters what the pick pass would draw (three drops
      // material.visible===false objects before overrideMaterial), so the id buffer
      // must be re-rendered on the next pickAt — the camera/clip cadence check won't
      // catch it.
      this.idPicker?.setDirty();
      if (notify) {
        const stateObj: Record<string, VisibilityState> = {};
        const state_ = this.getState(path);
        if (state_) stateObj[path] = state_;
      }
      if (update) {
        this.update(this.updateMarker);
      }
    }
  };

  /**
   * Sets the bounding box for a given ID.
   * @param id - The ID of the group.
   */
  setBoundingBox = (id: string): void => {
    const group = this.rendered.nestedGroup.groups[id];
    if (group != null) {
      const toggleOff = this.lastBbox != null && id === this.lastBbox.id;
      this.removeLastBbox();
      if (!toggleOff) {
        this.showPickBox(id, id, group, null);
      }
      this.update(false, false);
    }
  };

  /**
   * Refresh clipping plane
   * @param index - index of the plane: 0,1,2
   * @param value - distance on the clipping normal from the center
   */
  refreshPlane = (index: ClipIndex, value: number): void => {
    if (!this.ready) return;
    const sliderKeys = ["clipSlider0", "clipSlider1", "clipSlider2"] as const;
    this.state.set(sliderKeys[index], value);
    this.rendered.clipping.setConstant(index, value);
    this.update(this.updateMarker);
  };

  /**
   * Backup animation (for switch to explode animation)
   */
  backupAnimation(): void {
    if (this.animation.hasTracks()) {
      this.animation.backup();
    }
  }

  /**
   * Restore animation (for switch back from explode animation)
   */
  restoreAnimation(): void {
    if (this.animation.hasBackup()) {
      const params = this.animation.restore();
      this.initAnimation(params.duration!, params.speed!, "A", params.repeat!);
    }
  }

  /**
   * Handler for the animation control
   * @param btn - the pressed button as string: "play", "pause", "stop"
   */
  controlAnimation = (btn: string): void => {
    if (!this.clipAction) return;
    switch (btn) {
      case "play":
        this._endMoves("animation");
        this._pauseGroupPoses("animation");
        this._animationStarted = true;
        if (this.clipAction.paused) {
          this.clipAction.paused = false;
        }
        this.clipAction.play();
        this._setAnimationPlaying(true);
        break;
      case "pause":
        this.clipAction.paused = !this.clipAction.paused;
        this._setAnimationPlaying(
          !this.clipAction.paused && this.clipAction.isRunning(),
        );
        break;
      case "stop":
        this.clipAction.stop();
        // stop() restores the parts' original transforms (three.js
        // AnimationMixer._deactivateAction -> restoreOriginalState), so they are
        // at their model positions again and points can be copied.
        this._animationStarted = false;
        this._setAnimationPlaying(false);
        // stop() also puts posed groups back where they are as built, when
        // the poses were drawn while the action was bound (a tool turned
        // explode off without stopping it): draw them again.
        if (this._posesPause === null) this._poses?.apply();
        this._resumeGroupPoses();
        break;
    }
  };

  /**
   * Set state of one entry of a treeview leaf given by an id
   * @param id - object id
   * @param state - 2 dim array [mesh, edges] = [0/1, 0/1]
   * @param _nodeType - node type (unused)
   * @param notify - whether to send notification or not.
   */
  setState = (
    id: string,
    state: VisibilityState,
    _nodeType: string = "leaf",
    notify: boolean = true,
  ): void => {
    this.rendered.treeview.setState(id, state);
    this.update(this.updateMarker, notify);
  };

  removeLastBbox(): void {
    if (this.lastBbox != null) {
      this.rendered.scene.remove(this.lastBbox.bbox);
      this.lastBbox.bbox.dispose();
      (this.lastBbox.bbox.material as THREE.Material).dispose();
      this.lastBbox.proxy?.dispose();
      this.lastBbox = null;
    }
  }

  /**
   * Show the pick box: around `proxy` (a component inside a solid; a marker for a
   * vertex) or else around the leaf's `group`. Replaces the current box.
   * @param id - The tree leaf of the pick.
   * @param component - What the box wraps (the leaf id for an object box).
   */
  private showPickBox(
    id: string,
    component: string,
    group: THREE.Object3D,
    proxy: ComponentProxy | null,
  ): void {
    this.removeLastBbox();
    let bbox: BoxHelper | PointMarker;
    if (proxy === null) {
      bbox = new BoxHelper(group, 0xff00ff);
    } else if (proxy.isPoint) {
      bbox = new PointMarker(proxy, 0xff00ff);
    } else {
      bbox = new BoxHelper(proxy, 0xff00ff);
    }
    this.lastBbox = { id, component, bbox, proxy, needsUpdate: false };
    this.rendered.scene.add(bbox);
  }

  /**
   * Stand-in for a picked face, edge or vertex inside a solid, so it gets a box of
   * its own. `null` for everything boxed as a whole object: tree picks, solid mode,
   * standalone leaves, and models without captured mesh geometry.
   */
  private componentProxy(
    component: PickedComponentRef | null,
  ): ComponentProxy | null {
    if (component === null || !component.inSolid) return null;
    const found = this.rendered.nestedGroup.meshGeometry.componentPoints(
      component.path,
    );
    if (found === null) return null;
    return new ComponentProxy(found.points, found.object);
  }

  /**
   * Whether picked points are positions on the model: not while parts may be
   * displaced from their model positions — explode mode, an animation that was
   * played or scrubbed and not stopped since (Stop puts the parts back), a move
   * loop, a z-scale
   * other than 1. PickHost member.
   */
  pointsOnModel(): boolean {
    if (this._displacement() !== null) return false;
    return this.zScale === undefined || this.zScale === 1;
  }

  /**
   * Why parts are not at their modelled positions: explode mode, an animation
   * that was played or scrubbed and not stopped, or a move loop
   * ({@link startMoves}); null when they are. (The z-scale
   * is checked by {@link pointsOnModel} only.)
   */
  private _displacement(): Displacement {
    const mode = this.state.get("animationMode");
    if (mode === "explode") return "explode";
    if (mode === "animation" && this._animationStarted) return "animation";
    if (this._moves !== null) return "moves";
    return null;
  }

  /**
   * Handle bounding box and notifications for picked elements
   * @param path - path of object
   * @param name - name of object (id = path/name)
   * @param meta - meta key pressed
   * @param shift - shift key pressed
   * @param _alt - alt key pressed (acts like a plain pick)
   * @param point - picked point
   * @param nodeType - node type
   * @param tree - whether from tree
   * @param component - the component a double-click picked (null for tree picks)
   */
  handlePick = (
    path: string,
    name: string,
    meta: boolean,
    shift: boolean,
    _alt: boolean,
    point: THREE.Vector3 | null,
    nodeType: string | null = "leaf",
    tree: boolean = false,
    component: PickedComponentRef | null = null,
  ): void => {
    // With the cursor pivot on, setting the camera target by hand has no purpose:
    // shift+meta double-click on the canvas does nothing (shift+meta on a tree
    // label is "hide other elements" and stays).
    if (shift && meta && !tree && this.state.get("cursorPivot")) {
      return;
    }
    const id = `${path}/${name}`;
    const object = this.rendered.nestedGroup.groups[id];
    if (object == null) {
      return;
    }
    let boundingBox: BoundingBox;
    if (object.parent != null) {
      boundingBox = new BoundingBox().setFromObject(object, true);
    } else {
      // ignore PlaneMesh group
      boundingBox = new BoundingBox();
      for (let i = 0; i < object.children.length - 1; i++) {
        boundingBox = boundingBox.expandByObject(object.children[i]);
      }
    }

    // A face, edge or vertex inside a solid is boxed on its own (a vertex gets a
    // marker); everything else gets the object's box.
    const proxy = this.componentProxy(component);
    const pickBox =
      proxy === null
        ? boundingBox
        : new BoundingBox().setFromObject(proxy, true);
    const boxKey = proxy === null || component === null ? id : component.path;
    const pickedPoint =
      point !== null && this.pointsOnModel()
        ? toVector3Tuple(point.toArray())
        : null;

    // Sent on every pick, also when it repeats the last one
    this.checkChanges(
      {
        lastPick: {
          path: path,
          name: name,
          component: component?.path ?? id,
          point: pickedPoint,
          boundingBox: pickBox,
          boundingSphere: pickBox.boundingSphere(),
        },
      },
      true,
      true,
    );

    const sameLeaf = this.lastBbox != null && this.lastBbox.id === id;
    if (
      this.lastBbox != null &&
      this.lastBbox.component === boxKey &&
      !meta &&
      !shift
    ) {
      this.removeLastBbox();
      this.rendered.treeview.toggleLabelColor(null, id);
    } else {
      if (this.animation.clipAction?.isRunning()) {
        this.bboxNeedsUpdate = true;
      }

      if (shift && meta) {
        this.removeLastBbox();
        if (tree) {
          this._isolate(id, nodeType ?? "leaf");
        } else {
          if (point !== null) {
            this.setCameraTarget(point);
            this.display.showTargetPointInfo(toVector3Tuple(point.toArray()));
          } else {
            const center = boundingBox.center();
            this.setCameraTarget(new THREE.Vector3(...center));
            this.display.showCenterInfo(center);
          }
        }
      } else if (shift) {
        this.removeLastBbox();
        this._isolate(id, nodeType ?? "leaf");
        const center = boundingBox.center();
        this.setCameraTarget(new THREE.Vector3(...center));
        this.display.showCenterInfo(center);
      } else if (meta) {
        this._recordHidden(id);
        this.setState(id, [0, 0], nodeType ?? "leaf");
      } else {
        // plain and alt double-click (and tree click): box and info of the pick
        const part = boxKey === id ? null : boxKey.slice(id.length + 1);
        if (proxy !== null && proxy.isPoint) {
          this.display.showPointInfo(path, name, part, pickBox.center());
        } else {
          this.display.showBoundingBoxInfo(path, name, pickBox, part);
        }
        this.showPickBox(id, boxKey, object, proxy);
        // The label of the leaf is already highlighted when the last pick was in it
        if (!sameLeaf) this.rendered.treeview.openPath(id);
      }
    }
    // A stand-in no box took over
    if (proxy !== null && this.lastBbox?.proxy !== proxy) proxy.dispose();
    if (this._studioManager.isActive) {
      this.display.onSelectionChanged(this.lastBbox?.id ?? null);
    }
    this.update(true);
  };

  /**
   * Show only the tree node `id` (a leaf or a whole subtree): hide everything, then
   * show the node with its edges (without them in Studio, which shows no edges).
   * The shift (isolate) pick and the context menu's "Hide all others".
   */
  private _isolate(id: string, nodeType: string = "leaf"): void {
    this.rendered.treeview.hideAll();
    const showEdges = this._studioManager.isActive ? 0 : 1;
    this.setState(id, [1, showEdges], nodeType);
  }

  // ---------------------------------------------------------------------------
  // Split View
  // ---------------------------------------------------------------------------

  /**
   * Draw two groups of the model at the same place through one camera, `left`
   * left of a vertical divider and `right` right of it (see {@link SplitView}).
   * The user drags the divider; double-click puts it back in the middle.
   *
   * A split set while one is on keeps the divider where it is, unless it gives
   * a `position`, so a host can swap the sides or relabel them without moving
   * it; the divider's place is also kept across new models. A host that keeps
   * the place itself passes `position` and hears of the user's drags through
   * `onMoved`. `null` turns the split off; the next one starts in the middle.
   * The groups are looked up at every frame, so the split may be set before the
   * model that holds them. Each side draws its own clipping caps and their
   * outline.
   *
   * Not drawn in Studio mode, whose composer draws the scene in its own passes.
   * TODO: split in Studio mode (the composer would draw each side's strip),
   * and in {@link captureView}, which draws both groups over each other.
   * @param options - the groups' paths and labels, or null for no split.
   * @public
   */
  setSplit(options: SplitOptions | null): void {
    if (options === null) {
      this._split = null;
      this._splitDivider?.dispose();
      this._splitDivider = null;
    } else {
      if (this._split === null) {
        this._split = new SplitView(options);
        this._splitDivider = new SplitDivider(
          this.display.cadView,
          this.setSplitPosition,
          (position) => {
            this.setSplitPosition(position);
            this._split?.options.onMoved?.(this._split.position);
          },
        );
        // First in the view, as the view cube is: over the canvas, under
        // every panel (the measure tools', the status line) after it.
        this.display.cadView.prepend(this._splitDivider.element);
      }
      this._split.options = options;
      if (options.position !== undefined) {
        this._split.position = Math.min(1, Math.max(0, options.position));
      }
      this._splitDivider!.setPosition(this._split.position);
      this._splitDivider!.setLabels(
        options.leftLabel ?? "",
        options.rightLabel ?? "",
      );
    }
    this.idPicker?.setDirty();
    this.update(true, false);
  }

  /**
   * Move the split's divider to `position`, a share of the view's width from
   * its left edge (0 to 1). Nothing without a split.
   * @public
   */
  setSplitPosition = (position: number): void => {
    if (this._split === null) return;
    this._split.position = Math.min(1, Math.max(0, position));
    this._splitDivider?.setPosition(this._split.position);
    // The pick buffer is drawn split too: what is under the cursor changed.
    this.idPicker?.setDirty();
    this.update(true, false);
  };

  /**
   * The split on screen: its groups, labels and the divider's place as a share
   * of the view's width; null without a split.
   * @public
   */
  getSplit(): (SplitOptions & { position: number }) | null {
    if (this._split === null) return null;
    return { ...this._split.options, position: this._split.position };
  }

  // ---------------------------------------------------------------------------
  // Moves
  // ---------------------------------------------------------------------------

  /**
   * Play the given groups' moves as a loop until {@link stopMoves}: each group
   * glides from where it is drawn to where its move came from, rests there,
   * glides back and rests again ({@link MoveLoop}), eased at each end. Shows no
   * animation controls (no speed, no scrubbing): the host has its own toggle.
   * A loop set while one plays replaces it.
   *
   * Explode and the model's own animation move the same groups, so one ends the
   * other: starting the loop turns explode off and stops the model's animation,
   * and starting either of those ends the loop and tells the host through
   * `onStop`; so does clearing the model. Space and Escape act on the model's
   * animation only.
   *
   * Renders only while a group moves: the render loop stops during the pauses
   * and when the loop ends. Labels attached to a group (`AnnotationLabel.group`)
   * travel with it, showing its move's `labelNote` while the loop plays.
   *
   * TODO: the clipping caps of a moving part stay where the part is drawn, as
   * they do under explode.
   * @param options - the groups' moves.
   * @public
   */
  startMoves(options: MovesOptions): void {
    this._clearMoves();
    if (this.state.get("animationMode") === "explode") {
      this.setExplode(false);
    } else if (this._animationStarted) {
      this.controlAnimation("stop");
    }
    // The loop starts from the places as built, and puts the groups back
    // there when it ends.
    this._pauseGroupPoses("moves");
    this._moves = new MoveLoop(
      this.rendered.nestedGroup.groups,
      options,
      performance.now(),
    );
    this.setLoopReason("moves", true);
  }

  /**
   * End the loop of {@link startMoves} and put every group back where it is
   * drawn. Nothing without a loop.
   * @public
   */
  stopMoves(): void {
    if (this._moves === null) return;
    this._clearMoves();
    this.setLoopReason("moves", false);
    this._resumeGroupPoses();
    this.idPicker?.setDirty();
    this.update(true, false);
  }

  /** The viewer ends the loop itself (see {@link MovesOptions.onStop}). */
  private _endMoves(reason: MovesStopReason): void {
    const moves = this._moves;
    if (moves === null) return;
    this.stopMoves();
    moves.options.onStop?.(reason);
  }

  /** Drop the loop and its pause timer with the groups back in place; no render. */
  private _clearMoves(): void {
    if (this._movesResumeTimer !== null) clearTimeout(this._movesResumeTimer);
    this._movesResumeTimer = null;
    this._moves?.restore();
    this._moves = null;
  }

  /**
   * Pose the moving groups for this frame. In a pause nothing changes, so the
   * render loop stops (this frame shows the end pose) and a timer starts it
   * again when the pause ends.
   */
  private _stepMoves(): void {
    if (this._moves === null) return;
    const restMs = this._moves.frame(performance.now());
    if (restMs > 0 && this._loopReasons.has("moves")) {
      this.setLoopReason("moves", false);
      this._movesResumeTimer = setTimeout(() => {
        this._movesResumeTimer = null;
        if (this._moves !== null) this.setLoopReason("moves", true);
      }, restMs);
    }
  }

  // ---------------------------------------------------------------------------
  // Group poses and collisions
  // ---------------------------------------------------------------------------

  /**
   * Draw groups of the model at rigid poses until they change: each move maps
   * a group's place as built onto the place it is drawn at (turned by `angle`
   * about `axis` through `center`, then shifted by `offset`, in model
   * coordinates; `labelNote` is not used). Moves of one path apply in list
   * order, and a posed group inside a posed group gets its parent's pose
   * after its own ({@link GroupPoses}), so a part on the joint chain
   * root … j can be given as [M_j, …, M_root]. Groups not named, and groups
   * named before but not now, are drawn as built; null or [] draws the model
   * as built. Moves of paths not in the model are skipped.
   *
   * Cheap enough for every slider input: it sets a few transforms and draws
   * one frame. Picking, the selection box, clipping, labels attached to a
   * group and the measure tools see the parts where they are drawn; so does
   * Copy for agent, whose click point is then a drawn place (the host says
   * which pose it is): a pose is not a displacement ({@link pointsOnModel}).
   *
   * **Held back, not ended**, while something else moves the same groups from
   * their places as built: explode, the model's own animation once played or
   * scrubbed, and a move loop ({@link startMoves}). The groups go back to as
   * built before that starts, and to their poses when it ends (explode off,
   * the animation stopped, the loop stopped). Poses set meanwhile are kept
   * for then. {@link groupPosesPausedBy} says why they are held back, and the
   * listener of {@link setGroupPosesPauseListener} hears of each change.
   *
   * A new model (`clear()`) drops the poses with the groups, without telling
   * the host: the host that keeps a pose sets it again on the new model.
   * @param poses - the groups' moves from as built, or null for none.
   * @public
   */
  setGroupPoses(poses: GroupMove[] | null): void {
    if (!this._rendered) return;
    this._poses ??= new GroupPoses(this.rendered.nestedGroup.groups);
    this._poses.set(poses);
    const displaced = this._displacement();
    if (displaced !== null && this._poses.current !== null) {
      // Normally restored already when the displacement started.
      if (this._poses.active) this._poses.restore();
      this._setPosesPause(displaced as GroupPosesPause);
    } else {
      this._poses.apply();
      this._setPosesPause(null);
    }
    if (this.lastBbox !== null) this.lastBbox.needsUpdate = true;
    this.idPicker?.setDirty();
    this.update(true, false);
  }

  /**
   * The poses as last set by {@link setGroupPoses} (also while held back);
   * null for none.
   * @public
   */
  getGroupPoses(): GroupMove[] | null {
    return this._poses?.current ?? null;
  }

  /**
   * Why the poses of {@link setGroupPoses} are held back (the groups drawn as
   * built meanwhile): "explode", "animation" or "moves"; null while they are
   * drawn, or when there are none.
   * @public
   */
  groupPosesPausedBy(): GroupPosesPause | null {
    return this._posesPause;
  }

  /**
   * The host's elements over the view (a panel, a toolbar) that annotation
   * plates must keep out of: the overlay places labels and dimension texts
   * around them. Read for every frame drawn, so a panel that moves or folds is
   * followed; elements not shown take no room. The view cube, and in glass
   * mode the tree and the info panel, are kept out of always. Null for none.
   * @public
   */
  setAnnotationKeepOut(elements: (() => Element[]) | null): void {
    this._annotationKeepOut = elements;
    if (this._rendered) this.update(true, false);
  }

  /**
   * Replace the annotations of the model on screen (dimensions, labels,
   * highlights, HUD; the format of `shapes.annotations`), leaving the model
   * as it is: a host that explains a pose redraws the explanation alone.
   * Null removes them. A later model brings its own.
   * @public
   */
  setAnnotations(data: AnnotationsData | null): void {
    if (!this._rendered || this._makeAnnotations === null) return;
    const scene = this.rendered.scene;
    const old = scene.getObjectByName("annotations");
    if (old instanceof Annotations) {
      scene.remove(old);
      old.dispose();
    }
    // Annotations that ride on a group take where it is as built from the
    // group when they are made: made while posed, they would take the pose
    // for as built.
    const posed = this._poses?.active === true;
    if (posed) this._poses!.restore();
    const annotations = this._makeAnnotations(data);
    if (posed) this._poses!.apply();
    if (annotations !== null) scene.add(annotations);
    this.update(true, false);
  }

  /**
   * The values of the host's joints by name (degrees, mm), which annotations
   * that change with a joint read: a label's text over joints, a HUD plot's
   * "now" marker. A host with joints sets them whenever it poses the model.
   * Null for none: such annotations show what they show as built.
   * @public
   */
  setAnnotationValues(values: Record<string, number> | null): void {
    this._annotationValues = { ...(values ?? {}) };
    if (this._rendered) this.update(true, false);
  }

  /** The areas plates keep out of, in CSS pixels of the canvas. */
  private _annotationKeepOutRects(): AnnotationRect[] {
    const canvas = this.renderer.domElement.getBoundingClientRect();
    const elements: Element[] = [...(this._annotationKeepOut?.() ?? [])];
    const cube = this.display.viewCube?.element;
    if (cube !== undefined) elements.push(cube);
    // The Sections tool's window, while it is open (hidden, it has no size).
    elements.push(this.display.sectionPanel);
    // In glass mode the tree and the info panel float over the view.
    if (this.display.glass) {
      for (const name of [
        "tcv_cad_tree",
        "tcv_cad_info",
        "tcv_toggle_info_wrapper",
      ]) {
        const element = this.display.container.getElementsByClassName(name)[0];
        if (element !== undefined) elements.push(element);
      }
    }
    const rects: AnnotationRect[] = [];
    for (const element of elements) {
      const r = element.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      rects.push({
        x: r.left - canvas.left,
        y: r.top - canvas.top,
        w: r.width,
        h: r.height,
      });
    }
    return rects;
  }

  /**
   * Hear when the poses are held back (the reason) and drawn again (null),
   * e.g. to grey out a host's joint sliders. Null removes the listener.
   * @public
   */
  setGroupPosesPauseListener(
    listener: ((reason: GroupPosesPause | null) => void) | null,
  ): void {
    this._posesPauseListener = listener;
  }

  /** Hold the poses back for `reason`: the groups as built, poses kept. */
  private _pauseGroupPoses(reason: GroupPosesPause): void {
    if (this._poses?.current == null || this._posesPause !== null) return;
    this._poses.restore();
    this._setPosesPause(reason);
  }

  /**
   * Draw held-back poses again once nothing else displaces the groups. Also
   * runs before every frame, as a net for a way out of explode or the
   * animation that does not say so.
   */
  private _resumeGroupPoses(): void {
    if (this._posesPause === null || this._displacement() !== null) return;
    this._poses?.apply();
    this._setPosesPause(null);
    if (this.lastBbox !== null) this.lastBbox.needsUpdate = true;
    this.idPicker?.setDirty();
  }

  private _setPosesPause(reason: GroupPosesPause | null): void {
    if (reason === this._posesPause) return;
    this._posesPause = reason;
    this._posesPauseListener?.(reason);
  }

  /**
   * Unlock dragging joints in the view. A click on a part a joint moves
   * selects that joint: its parts take the hover tint and its handle shows,
   * small and amber like the section planes' (a prismatic joint an arrow
   * along its travel, standing where the part was clicked; a revolute joint a
   * short arc around its axis there). Dragging the handle, or pressing on a
   * jointed part and moving past a few pixels, drives that joint. Null locks
   * again: no handle, picking as before.
   *
   * The viewer knows no joint chains: `gizmos` are the joints as drawn now
   * (axis and origin already carried by their parents' poses), and a drag
   * only reports values through `callbacks.onDrag(name, value)` (clamped to
   * the limits). The host poses the model ({@link setGroupPoses}) and calls
   * this again with the new values; the drag and the selection go on across
   * such calls. `callbacks` are kept when left out of a later call.
   *
   * While unlocked:
   * - a click on a jointed part (the joint with the longest matching path in
   *   its `parts`, the deepest; a follower's `leader`) selects it, on another
   *   one switches, on a fixed part or the background selects none
   *   (`callbacks.onSelect`); only the selected joint has a handle;
   * - a press on the handle, or on a jointed part, that moves more than a few
   *   pixels drags that joint (and selects it); the camera is frozen for the
   *   drag. Other presses orbit, pan and zoom as always; so do the wheel, the
   *   right button and a SpaceMouse;
   * - the hovered or dragged handle lights up and shows the joint's value and
   *   its limits; the usual hover highlight, click selection and double-click
   *   pick are off (the right-click menu stays);
   * - Escape during a drag asks for the value from before it
   *   (`onDrag(name, start)`, then `onDragEnd(name, true)`);
   * - explode, the model's own animation, a move loop and Studio hide the
   *   handle and the lit parts and turn dragging off (picking comes back
   *   meanwhile).
   *
   * A new model (`clear()`) locks: the host sets the joints again.
   * @param gizmos - the joints as drawn now, or null to lock.
   * @param callbacks - what a drag or a selection tells the host.
   * @public
   */
  setJointGizmos(
    gizmos: JointGizmo[] | null,
    callbacks?: JointGizmoCallbacks,
  ): void {
    if (gizmos === null || !this._rendered) {
      this._jointGizmos?.dispose();
      this._jointGizmos = null;
      if (this._rendered) this.update(true, false);
      return;
    }
    this._jointGizmos ??= new JointGizmoController({
      canvas: this.renderer.domElement,
      camera: () => this.rendered.camera.getCamera(),
      extentOf: (paths) => this._jointExtent(paths),
      frameOf: (paths) => this._jointFrame(paths),
      highlightParts: (paths) => {
        this.rendered.nestedGroup.highlight?.setHoverPaths(paths ?? []);
      },
      pickPart: (x, y) => this.pickingController.partAt(x, y),
      blocked: () =>
        this._displacement() ?? (this.studioActive ? "studio" : null),
      suspendPicking: (flag) => this.pickingController.setSuspended(flag),
      render: () => this.update(true, false),
    });
    this._jointGizmos.set(gizmos, callbacks);
    this._jointGizmos.beforeRender();
  }

  /**
   * The joints as last set by {@link setJointGizmos}; null while locked.
   * @public
   */
  getJointGizmos(): JointGizmo[] | null {
    return this._jointGizmos?.current ?? null;
  }

  /**
   * Select the joint `name` while unlocked, as a click on its part would
   * (its handle at the middle of its parts), or none with null. For a host's
   * list of joints. Tells `callbacks.onSelect` when the selection changes.
   * @public
   */
  selectJointGizmo(name: string | null): void {
    this._jointGizmos?.selectJoint(name);
  }

  /**
   * The selected joint's name; null while none is selected or locked.
   * @public
   */
  getSelectedJointGizmo(): string | null {
    return this._jointGizmos?.selectedName ?? null;
  }

  /**
   * Where each joint is on the page, in client coordinates: a point on its
   * handle to press (only the selected joint's, while shown) and the middle
   * of its parts; [] while locked. For hosts that point at a joint, and for
   * tests that drag one.
   * @public
   */
  jointGizmoHandles(): JointGizmoHandle[] {
    return this._jointGizmos?.handles() ?? [];
  }

  /** The world matrix of the first leaf part under `paths`, which a joint's pose moves. */
  private _jointFrame(paths: string[]): THREE.Matrix4 | null {
    const groups = this.rendered.nestedGroup.groups;
    for (const path of paths) {
      const root = groups[path];
      if (root === undefined) continue;
      let leaf: THREE.Object3D | null = null;
      root.traverse((object) => {
        if (leaf === null && isObjectGroup(object)) leaf = object;
      });
      if (leaf === null) continue;
      const found = leaf as THREE.Object3D;
      found.updateWorldMatrix(true, false);
      return found.matrixWorld.clone();
    }
    return null;
  }

  /**
   * The parts at `paths` (leaf or group paths) as drawn now, rigid with them:
   * each face mesh's box in its own frame, carried into the world. The
   * anchor is the mean of the boxes' centres.
   */
  private _jointExtent(paths: string[]): JointExtent | null {
    const groups = this.rendered.nestedGroup.groups;
    const corners: THREE.Vector3[] = [];
    const centers: THREE.Vector3[] = [];
    const seen = new Set<THREE.Object3D>();
    for (const path of paths) {
      const root = groups[path];
      if (root === undefined) continue;
      root.updateWorldMatrix(true, true);
      root.traverse((object) => {
        if (!isObjectGroup(object) || seen.has(object)) return;
        seen.add(object);
        const mesh = object.front ?? object.edges ?? null;
        if (mesh === null) return;
        const geometry = mesh.geometry as THREE.BufferGeometry;
        if (geometry.boundingBox === null) geometry.computeBoundingBox();
        const box = geometry.boundingBox;
        if (box === null || box.isEmpty()) return;
        const world = mesh.matrixWorld;
        centers.push(box.getCenter(new THREE.Vector3()).applyMatrix4(world));
        for (const x of [box.min.x, box.max.x]) {
          for (const y of [box.min.y, box.max.y]) {
            for (const z of [box.min.z, box.max.z]) {
              corners.push(new THREE.Vector3(x, y, z).applyMatrix4(world));
            }
          }
        }
      });
    }
    if (centers.length === 0) return null;
    const anchor = new THREE.Vector3();
    for (const center of centers) anchor.add(center);
    return { anchor: anchor.divideScalar(centers.length), corners };
  }

  /**
   * The pairs of leaf parts that overlap now, deeper than a contact
   * tolerance, but not as built, among parts posed differently from each
   * other ({@link CollisionIndex}): parts on one joint, or both unposed, are
   * never a pair; parts that only touch (a washer seated on a face, a shaft
   * in a bore of its radius, flush faces sliding) are not a collision; a pair
   * that already overlaps as built (a press fit) is never reported.
   *
   * Marks the collisions unless `tint: false`: thick red lines where the
   * parts cross (faint where hidden by the model), and a light red tint on
   * the parts; marks of the last check that no longer hold come off.
   *
   * Fast enough to run while a pose slider is dragged on tens of parts and
   * 10⁵ triangles: boxes first, then triangle tests through a BVH per
   * geometry. The first check of a model builds the BVHs of the parts it
   * needs (tens of milliseconds); a part's as-built answer is kept for the
   * model.
   *
   * Known gaps: a pair overlapping as built is never reported, however far
   * it moves into itself later; a part wholly inside another without
   * crossing faces is not found. Held-back poses (explode etc.) count as
   * none: no pairs.
   * @param options - parts to leave out (`ignore`, e.g. cables), the contact
   *   `tolerance` (model units; default 0.05 or 5e-4 of the model's
   *   diagonal, whichever is larger), and `tint`.
   * @returns the colliding pairs, each sorted by path.
   * @public
   */
  checkCollisions(options: CollisionOptions = {}): CollisionPair[] {
    if (!this._rendered) return [];
    const mark = options.tint !== false;
    let pairs: CollisionPair[] = [];
    let segments: number[] = [];
    if (this._poses?.active === true) {
      this._collisions ??= this._buildCollisionIndex();
      const poses = this._poses;
      ({ pairs, segments } = this._collisions.check(
        (group, target) => poses.deltaOf(group, target),
        options,
        mark,
      ));
    }
    if (mark) {
      this._drawCollisionLines(segments);
      this._tintCollisions(new Set(pairs.flat()));
    }
    return pairs;
  }

  /**
   * Take the marks of {@link checkCollisions} off: the crossing lines and the
   * parts' tint.
   * @public
   */
  clearCollisionTint(): void {
    if (!this._rendered) return;
    this._drawCollisionLines([]);
    this._tintCollisions(new Set());
  }

  /**
   * Draw exactly these crossing segments (world coordinates, 6 numbers each)
   * as the collision lines, replacing the last ones.
   */
  private _drawCollisionLines(segments: number[]): void {
    const old = this._collisionLines;
    if (old === null && segments.length === 0) return;
    if (old !== null) {
      old.removeFromParent();
      old.traverse((object) => {
        const line = object as THREE.Mesh;
        line.geometry?.dispose();
        (line.material as THREE.Material | undefined)?.dispose();
      });
      this._collisionLines = null;
    }
    if (segments.length > 0) {
      const lines = new THREE.Group();
      lines.name = "collisionLines";
      // The segments lie on the parts shrunk by the tolerance, just inside
      // both: the pull toward the camera must clear that as well as the
      // depth bias annotations use.
      const bias = Math.max(
        Math.max(this.bb_radius, 1e-3) * 2e-3,
        3 * (this._collisions?.defaultTolerance ?? 0),
      );
      const clipping = this.rendered.clipping;
      lines.add(
        ...edgeHighlight(
          {
            segments,
            color: `#${new THREE.Color(COLLISION_COLOR).getHexString()}`,
            width: COLLISION_LINE_PX,
          },
          bias,
          {
            planes: clipping.clipPlanes,
            intersection: () => this.state.get("clipIntersection") === true,
          },
        ),
      );
      this.rendered.scene.add(lines);
      this._collisionLines = lines;
    }
    this.update(true, false);
  }

  /** The model's leaf parts that have faces. */
  private _buildCollisionIndex(): CollisionIndex {
    const groups = this.rendered.nestedGroup.groups;
    return new CollisionIndex(
      Object.entries(groups).flatMap(([path, group]) =>
        isObjectGroup(group) && group.front !== null
          ? [{ path, group, mesh: group.front, geometry: group.front.geometry }]
          : [],
      ),
    );
  }

  /**
   * Tint exactly the parts at `paths` light red. The tint is the part's colour:
   * hover and selection highlight it and give it back as for any colour, and
   * the part's own colour returns when the tint comes off.
   *
   * TODO: Studio mode swaps the materials; a part tinted there, or tinted
   * before entering it, is not handled.
   */
  private _tintCollisions(paths: Set<string>): void {
    const groups = this.rendered.nestedGroup.groups;
    // A material showing its part's colour, not a hover or selection
    // highlight: only that one takes the tint, or gives it back, now.
    const showsOwn = (
      mesh: { material: { color: THREE.Color } } | null,
      own: THREE.Color | null,
    ) => mesh !== null && own !== null && mesh.material.color.equals(own);
    let changed = false;
    for (const [path, tinted] of this._collisionTint) {
      if (paths.has(path)) continue;
      const { group, color, back } = tinted;
      if (showsOwn(group.front, group.originalColor)) {
        group.front!.material.color = color!.clone();
      }
      if (showsOwn(group.back, group.originalBackColor)) {
        group.back!.material.color = back!.clone();
      }
      group.originalColor = color;
      group.originalBackColor = back;
      this._collisionTint.delete(path);
      changed = true;
    }
    for (const path of paths) {
      const group = groups[path];
      if (!isObjectGroup(group) || this._collisionTint.has(path)) continue;
      const { originalColor: color, originalBackColor: back } = group;
      this._collisionTint.set(path, { group, color, back });
      const red = new THREE.Color(COLLISION_COLOR);
      const tint = (own: THREE.Color | null) =>
        (own ?? red).clone().lerp(red, COLLISION_TINT);
      const front = tint(color);
      const backTint = tint(back);
      if (showsOwn(group.front, color)) group.front!.material.color = front;
      if (showsOwn(group.back, back)) {
        group.back!.material.color = backTint.clone();
      }
      group.originalColor = front;
      if (back !== null) group.originalBackColor = backTint;
      changed = true;
    }
    if (changed) this.update(true, false);
  }

  // ---------------------------------------------------------------------------
  // Compare Button
  // ---------------------------------------------------------------------------

  /**
   * Show a compare button in the main toolbar, for a host that compares
   * versions of the model, or hide it with null (it is hidden until set). The
   * renderer knows nothing of what comparing means: it draws the button
   * greyed (`enabled` false, `title` then the reason) or pressed (`active`),
   * and calls `onClick` on a click while enabled. A click changes nothing by
   * itself; the host sets the button again when its state changes.
   * @param options - the button's state and click handler, or null to hide it.
   * @public
   */
  setCompareButton(options: CompareButtonOptions | null): void {
    this.display.setCompareButton(options);
  }

  /** Draw each side of the split with {@link SplitView.drawSides}; false without a split to draw. */
  private _drawSplitSides(draw: (x: number, width: number) => void): boolean {
    if (this._split === null || this._studioManager.isActive) return false;
    const clipping = this.rendered.clipping;
    return this._split.drawSides(
      this.rendered.nestedGroup.groups,
      this.state.get("cadWidth"),
      draw,
      (group) => clipping.capsUnder(group),
    );
  }

  // ---------------------------------------------------------------------------
  // Context Menu
  // ---------------------------------------------------------------------------

  /**
   * Open the right-click menu for a part (a leaf picked in the canvas, with the
   * face, edge or vertex under the cursor, or any row of the tree), or for the
   * background when `target` is null. Visibility goes through the tree's states,
   * like the checkboxes, so the tree, the canvas and the host's state
   * notifications stay in step. PickHost member.
   * @param target - the part, or null for the background.
   * @param clientX - horizontal client coordinate of the click.
   * @param clientY - vertical client coordinate of the click.
   */
  openContextMenu = (
    target: ContextMenuTarget | null,
    clientX: number,
    clientY: number,
  ): void => {
    if (!this.ready) return;
    const treeview = this.rendered.treeview;
    const path = target?.path ?? null;
    const node = path === null ? null : treeview.findNodeByPath(path);
    const t = this.display.t;
    // TODO: keep the node highlighted while the menu is open. Today the canvas
    // keeps the hover highlight of the right-click only until the next render,
    // and a tree row loses its highlight when the mouse moves on to the menu.
    const shown =
      node !== null &&
      node.state.some((s) => s === States.selected || s === States.mixed);
    // Studio's materials are shared between parts: no transparency per part
    const ghosting = node !== null && !this._studioManager.isActive;
    // A node that is all transparent already gets the way back instead
    const opaque = ghosting && path !== null && this._allTransparent(path);
    const othersOpaque =
      ghosting && path !== null && this._allTransparent(path, true);
    this._contextMenu.open(clientX, clientY, [
      {
        label: t("contextMenu.hide"),
        enabled: shown,
        action: () => {
          if (node === null) return;
          // Unchecking the node: faces, and edges with them while the two
          // checkboxes are linked. Unlinked, or with faces it does not have (edges
          // only), the edges are unchecked as well, as the tree's hideAll() does.
          treeview.toggleIcon(node, 0, false);
          if (!treeview.linkIcons || node.state[0] === States.disabled) {
            treeview.toggleIcon(node, 1, false);
          }
        },
      },
      {
        label: t("contextMenu.hideOthers"),
        enabled: node !== null,
        action: () => {
          if (node === null || path === null) return;
          this._isolate(path, treeview.isLeaf(node) ? "leaf" : "node");
        },
      },
      {
        label: t(opaque ? "contextMenu.opaque" : "contextMenu.transparent"),
        enabled: ghosting,
        action: () => {
          if (path === null) return;
          if (opaque) {
            this._makeOpaque(path);
          } else {
            this._ghost(path, false);
          }
        },
      },
      {
        label: t(
          othersOpaque
            ? "contextMenu.othersOpaque"
            : "contextMenu.othersTransparent",
        ),
        enabled: ghosting,
        action: () => {
          if (path === null) return;
          // The way back leaves the node itself as it is
          if (othersOpaque) {
            this._makeOpaque(path, true);
          } else {
            this._ghost(path, true);
          }
        },
      },
      {
        label: t("contextMenu.showAll"),
        enabled: true,
        action: () => {
          // Every part opaque again, or transparent if the toolbar says so
          this._unghost();
          treeview.showAll();
        },
      },
      {
        label: t("contextMenu.copyForAgent"),
        enabled: true,
        action: () => this._copyForAgent(target),
      },
    ]);
  };

  /** Open the context menu for a tree row. */
  private openTreeContextMenu = (
    path: string,
    clientX: number,
    clientY: number,
  ): void => {
    this.openContextMenu(
      { path, component: null, point: null },
      clientX,
      clientY,
    );
  };

  /**
   * Ghost the parts of the tree node `path` (a leaf or a subtree), or with
   * `others` every other part and make the node's own parts opaque: SolidWorks'
   * "isolate, others transparent". The faces use the global transparency's
   * per-part switch, so the toolbar's transparency button resets them, as does
   * "Show all"; the edges fade as well, or a ghost's edges would draw as
   * strongly as the opaque parts' and bury them.
   */
  private _ghost(path: string, others: boolean): void {
    const groups = this.rendered.nestedGroup.groups;
    for (const key in groups) {
      const group = groups[key];
      if (!(group instanceof ObjectGroup)) continue;
      const inside = key === path || key.startsWith(`${path}/`);
      if (others || inside) {
        const ghost = others ? !inside : true;
        group.setTransparent(ghost);
        this._fadeEdges(group, ghost);
      }
    }
    this.update(this.updateMarker);
  }

  /**
   * Whether every part of the tree node `path`, or with `others` every part
   * outside it, is transparent; false when there is no such part. Ghosted and
   * transparent through the toolbar's button count alike, as they look alike:
   * with the button on, the menu offers to make the clicked part opaque.
   */
  private _allTransparent(path: string, others: boolean = false): boolean {
    let found = false;
    const groups = this.rendered.nestedGroup.groups;
    for (const key in groups) {
      const group = groups[key];
      if (!(group instanceof ObjectGroup)) continue;
      const inside = key === path || key.startsWith(`${path}/`);
      if (inside === others) continue;
      if (!group.transparent) return false;
      found = true;
    }
    return found;
  }

  /**
   * Make the parts of the tree node `path`, or with `others` every part
   * outside it, opaque again with their edges at full strength: the way back
   * from {@link _ghost}, and out of the toolbar's transparency for these parts
   * alone (the button stays on; pressing it sets all parts alike again).
   */
  private _makeOpaque(path: string, others: boolean = false): void {
    const groups = this.rendered.nestedGroup.groups;
    for (const key in groups) {
      const group = groups[key];
      if (!(group instanceof ObjectGroup)) continue;
      const inside = key === path || key.startsWith(`${path}/`);
      if (inside === others) continue;
      group.setTransparent(false);
      this._fadeEdges(group, false);
    }
    this.update(this.updateMarker);
  }

  /** End all ghosting: every part as the toolbar's transparency says. */
  private _unghost(): void {
    const nestedGroup = this.rendered.nestedGroup;
    for (const group of Object.values(nestedGroup.groups)) {
      if (group instanceof ObjectGroup) this._fadeEdges(group, false);
    }
    nestedGroup.setTransparent(this.state.get("transparent"));
  }

  /**
   * Ghost the objects among `groups` whose leaves ask to start see-through
   * (`ObjectGroup.startsSeeThrough`), as {@link _ghost} does, so the user can
   * switch them back as any ghosted part. Called once the objects have the
   * toolbar's transparency, which this overrides for them; with the toolbar's
   * transparency on they are transparent anyway, their edges faded as well.
   * In Studio mode they are as a ghosted part is there.
   */
  private _ghostSeeThrough(groups: Iterable<THREE.Object3D>): void {
    for (const group of groups) {
      if (!(group instanceof ObjectGroup) || !group.startsSeeThrough) continue;
      group.setTransparent(true);
      this._fadeEdges(group, true);
    }
  }

  /** Fade a ghosted part's edges, or give them their full strength back. */
  private _fadeEdges(group: ObjectGroup, fade: boolean): void {
    const material = group.edgeMaterial;
    if (material === null) return;
    // Fat lines blend already; simple lines blend from their first fade on
    if (fade) material.transparent = true;
    material.opacity = fade ? GHOST_EDGE_OPACITY : 1;
    material.needsUpdate = true;
  }

  /**
   * Copy the {@link agentReference} line for a context-menu target to the
   * clipboard and say so in the status line.
   */
  private _copyForAgent(target: ContextMenuTarget | null): void {
    const camera = this.rendered.camera.getCamera();
    const cameraTarget = this.rendered.controls.getTarget();
    const distance = camera.position.distanceTo(cameraTarget);
    const width = isOrthographicCamera(camera)
      ? (camera.right - camera.left) / camera.zoom
      : 2 *
        distance *
        Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) *
        camera.aspect;
    // The planes that cut the model: the three of the Clip tab, also where the
    // section planes put theirs, while the tab is on
    const cuts: ReferencedCut[] = [];
    if (this.renderer.localClippingEnabled && this.bbox !== null) {
      const box = this.bbox;
      for (const plane of this.rendered.clipping.clipPlanes) {
        let below = false;
        let above = false;
        for (const x of [box.min.x, box.max.x])
          for (const y of [box.min.y, box.max.y])
            for (const z of [box.min.z, box.max.z]) {
              const d = plane.distanceToPoint(new THREE.Vector3(x, y, z));
              below ||= d < 0;
              above ||= d > 0;
            }
        if (below && above) {
          cuts.push({ normal: plane.normal.clone(), constant: plane.constant });
        }
      }
    }
    // A component path ends in faces/faces_12, edges/edges_3 or vertices/vertices_0
    let component: ReferencedComponent | null = null;
    const info = target?.component ?? null;
    const match =
      info === null
        ? null
        : /\/(faces|edges|vertices)\/[^/]*?(\d+)$/.exec(info.path);
    if (info !== null && match !== null && info.topo !== "solid") {
      component = {
        topo: info.topo,
        index: Number(match[2]),
        geometry: this.rendered.nestedGroup.meshGeometry.resolve(info.path),
      };
    }
    const text = agentReference({
      title: document.title.trim(),
      path: target?.path ?? null,
      component,
      point: target?.point ?? null,
      view: {
        position: camera.position.clone(),
        target: cameraTarget.clone(),
        up: new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion),
        width,
        cuts,
        intersection: this.state.get("clipIntersection") === true,
      },
      displaced: !this.pointsOnModel(),
    });
    // TODO: hosts that block the clipboard (VS Code) get a copied point as a
    // notification; this line could travel the same way.
    copyText(text, this.display.container);
    const name =
      (target?.path ?? this.display.t("contextMenu.background")) +
      (component === null ? "" : ` ${component.topo}#${component.index}`);
    this.pickingController.showStatusMessage(
      this.display.t("contextMenu.copied", { name }),
    );
  }

  /**
   * Record a leaf about to be hidden via meta-double-click onto the hide-undo stack,
   * capturing its current (pre-hide) visibility state for a faithful restore. Dedups:
   * an existing entry for the same id is dropped so the id moves to the top.
   */
  private _recordHidden(id: string): void {
    const state = this.rendered.treeview.getState(id);
    if (state == null) return;
    this._hiddenUndo = this._hiddenUndo.filter((e) => e.id !== id);
    // getState returns the live node.state array — copy it, else the imminent
    // setState(id, [0, 0]) mutates it in place and the restore reads [0, 0]
    // (faces would come back but edges stay hidden).
    this._hiddenUndo.push({ id, state: [state[0], state[1]] });
  }

  /**
   * Restore the most recently meta-double-click-hidden leaf (LIFO), skipping entries
   * that no longer apply — removed objects, or ones already shown again via the tree.
   * In Studio the restored leaf keeps edges off (presentation); in CAD its pre-hide
   * edge state is restored. Bound to a meta-double-click on empty space, so a hidden
   * object can be brought back without the tree (notably in Studio). @public
   */
  showLastHidden = (): void => {
    while (this._hiddenUndo.length > 0) {
      const entry = this._hiddenUndo.pop();
      if (entry === undefined) return;
      if (this.rendered.nestedGroup.groups[entry.id] == null) continue; // removed
      const cur = this.rendered.treeview.getState(entry.id);
      if (cur != null && cur[0] === 1) continue; // already visible again
      const showEdges = this._studioManager.isActive ? 0 : entry.state[1];
      this.setState(entry.id, [1, showEdges], "leaf");
      return;
    }
  };

  // ---------------------------------------------------------------------------
  // Object Picking & Selection (delegated to PickingController)
  // ---------------------------------------------------------------------------

  /** Component under the cursor (hover); committed on left-click. */
  get lastObject(): PickedComponent | null {
    return this.pickingController.lastObject;
  }

  /** Last committed selection. */
  get lastSelection(): PickedComponent | null {
    return this.pickingController.lastSelection;
  }

  /** Tree-row hover: highlight the faces of the node at `path`, or clear on `null`. */
  handleTreeHover = (path: string | null): void => {
    this.pickingController.setTreeHover(path);
  };

  /**
   * Copy the world-space point under the cursor as `"x, y, z"` to the clipboard and
   * send it to the host as a `copiedPoint` notification (for hosts that block the
   * browser clipboard). Does nothing while parts may be displaced from their model
   * positions — explode mode, an animation that was played or scrubbed and not
   * stopped since (Stop puts the parts back), a z-scale other than 1 — or when no
   * visible component is under the cursor.
   * @returns true when a point was copied (the caller then consumes the key event).
   */
  copyPointUnderCursor(): boolean {
    if (!this.ready || !this.pointsOnModel()) return false;
    const point = this.pickingController.pointUnderCursor();
    if (point === null) return false;
    const coords = toVector3Tuple(point.toArray());
    const text = formatPoint(coords);
    copyText(text, this.display.container);
    if (this.notifyCallback !== null) {
      this.notifyCallback({ copiedPoint: { old: null, new: coords } });
    }
    // Until the mouse moves on, like the clicked point
    this.pickingController.showStatusMessage(
      this.display.t("status.copied", { point: text }),
    );
    return true;
  }

  /** Enable/disable the double-click pick handler (on when no tool is active). */
  setPickHandler(flag: boolean): void {
    this.pickingController.setPickHandler(flag);
  }

  /** Enable/disable click+key selection input (on while a select/measure tool is active). */
  setSelectionInput(flag: boolean): void {
    this.pickingController.setSelectionInput(flag);
  }

  /** Clear the current selection (and reset the select tool). Agent marks stay. */
  clearSelection = (): void => {
    this.pickingController.clearSelection();
  };

  /**
   * Make the given components the user's selection, as if the user had clicked them
   * with the select tool: highlighted, in the select tool's list and reported with
   * one `selected` notification. Replaces the current selection; agent marks stay.
   * @param paths - component paths as `lastPick.component` reports them, or solid
   *   paths for whole solids (also written "<solid>/solids/solids_0").
   * @returns the paths that name nothing in the current model.
   * @throws when the select tool is not active (it is not switched on).
   */
  setSelection = (paths: string[]): string[] => {
    if (!this.ready) {
      throw new Error("Viewer.render() must be called before setSelection()");
    }
    if (!this.cadTools.selectActive) {
      throw new Error(
        "Restoring a selection needs the select tool to be active",
      );
    }
    const registry = this.rendered.nestedGroup.registry;
    const targets: PathTarget[] = [];
    const unknown: string[] = [];
    for (const path of paths) {
      const target = resolvePath(registry, path);
      if (target === null) {
        unknown.push(path);
      } else {
        targets.push(target);
      }
    }
    this.pickingController.setSelection(targets);
    this.update(this.updateMarker);
    return unknown;
  };

  /**
   * Mark components for the user, in the agent colour, apart from the user's
   * selection: where both meet, the "agreed" colour shows. Replaces the previous
   * marks; `[]` clears them, as does a new model. Escape and switching a tool off
   * keep them.
   * @param paths - component paths as `lastPick.component` reports them (e.g.
   *   "/box/faces/faces_3"), or solid paths for whole solids ("/box", also
   *   "/box/solids/solids_0").
   * @returns the paths that name nothing in the current model.
   */
  setAgentHighlight = (paths: string[]): string[] => {
    if (!this.ready) {
      throw new Error(
        "Viewer.render() must be called before setAgentHighlight()",
      );
    }
    const nestedGroup = this.rendered.nestedGroup;
    const ids: number[] = [];
    const unknown: string[] = [];
    for (const path of paths) {
      const target = resolvePath(nestedGroup.registry, path);
      if (target === null) {
        unknown.push(path);
      } else if (target.kind === "component") {
        ids.push(target.info.id);
      } else {
        for (const face of target.faces) ids.push(face.id);
      }
    }
    nestedGroup.highlight?.setAgent(ids);
    this.update(this.updateMarker);
    return unknown;
  };

  /**
   * Handle a backend response sent by the backend
   * The response is a JSON object sent by the Python backend through VSCode
   * @param response
   */
  handleBackendResponse = (response: BackendResponse): void => {
    if (isToolResponse(response)) {
      this.cadTools.handleResponse(response);
      // The answer arrives without input: draw it.
      this._keepToolLoop();
    }
  };

  // ---------------------------------------------------------------------------
  // Appearance (Axes, Grid, Visual Settings)
  // ---------------------------------------------------------------------------

  /**
   * Get whether axes helpers are visible.
   * @returns true if axes are shown
   * @public
   */
  getAxes(): boolean {
    return this.state.get("axes");
  }

  /**
   * Show or hide the axes helper (X/Y/Z indicators).
   * @param flag - true to show axes, false to hide
   * @param notify - whether to send notification to callback
   * @public
   */
  setAxes = (flag: boolean, notify: boolean = true): void => {
    if (!this.ready) return;
    this.state.set("axes", flag, notify);
    this.rendered.axesHelper.setVisible(flag);
    this.update(this.updateMarker);
  };

  /**
   * Show/hide grids
   * @param action - one of "grid" (all grids), "grid-xy","grid-xz", "grid-yz"
   * @param flag - visibility flag
   * @param notify - whether to send notification or not.
   */
  setGrid = (action: string, flag: boolean, notify: boolean = true): void => {
    this.rendered.gridHelper.setGrid(action, flag);
    // Copy array to avoid reference comparison issues in state.set
    const [a, b, c] = this.rendered.gridHelper.grid;
    this.state.set("grid", [a, b, c], notify);
    this.update(this.updateMarker);
  };

  /**
   * Get visibility of grids.
   * @returns grids value.
   */
  getGrids(): [boolean, boolean, boolean] {
    return this.state.get("grid");
  }

  /**
   * Toggle grid visibility
   * @param grids - 3 dim grid visibility (xy, xz, yz)
   * @param notify - whether to send notification or not.
   */
  setGrids = (
    grids: [boolean, boolean, boolean],
    notify: boolean = true,
  ): void => {
    this.rendered.gridHelper.setGrids(...grids);
    // Copy array to avoid reference comparison issues in state.set
    const [a, b, c] = this.rendered.gridHelper.grid;
    this.state.set("grid", [a, b, c], notify);
    this.update(this.updateMarker);
  };

  /**
   * Set grid center
   * @param center - true for centering grid at (0,0,0)
   * @param notify - whether to send notification or not.
   */
  setGridCenter = (center: boolean, notify: boolean = true): void => {
    this.state.set("centerGrid", center, notify);
    this.rendered.gridHelper.centerGrid = center;
    this.rendered.gridHelper.setCenter(
      this.state.get("axes0"),
      this.state.get("up") === "Z",
    );
    this.update(this.updateMarker);
  };

  /**
   * Get location of axes.
   * @returns axes0 value, true means at origin (0,0,0)
   */
  getAxes0(): boolean {
    return this.state.get("axes0");
  }

  /**
   * Set whether grids and axes center at the origin or the object's boundary box center
   * @param flag - whether grids and axes center at the origin (0,0,0)
   * @param notify - whether to send notification or not.
   */
  setAxes0 = (flag: boolean, notify: boolean = true): void => {
    if (!this.ready) return;
    this.state.set("axes0", flag, notify);
    this.rendered.gridHelper.setCenter(flag, this.state.get("up") === "Z");
    this.rendered.axesHelper.setCenter(flag);
    this.update(this.updateMarker);
  };

  /**
   * Get transparency state of CAD objects.
   * @returns transparent value.
   */
  getTransparent(): boolean {
    return this.state.get("transparent");
  }

  /**
   * Set CAD objects transparency.
   * @param flag - whether to show the CAD object in transparent mode
   * @param notify - whether to send notification or not.
   * @public
   */
  setTransparent = (flag: boolean, notify: boolean = true): void => {
    this.state.set("transparent", flag, notify);
    // Also ends the context menu's ghosting of single parts
    this._unghost();
    this.update(this.updateMarker);
  };

  /**
   * Get blackEdges value.
   * @returns blackEdges value.
   */
  getBlackEdges(): boolean {
    return this.state.get("blackEdges");
  }

  /**
   * Show edges in black or the default edge color.
   * @param flag - whether to show edges in black
   * @param notify - whether to send notification or not.
   * @public
   */
  setBlackEdges = (flag: boolean, notify: boolean = true): void => {
    this.state.set("blackEdges", flag, notify);
    this.rendered.nestedGroup.setBlackEdges(flag);
    this.update(this.updateMarker);
  };

  /**
   * Show or hide the CAD tools panel
   * @param flag - whether to show tools
   * @param notify - whether to send notification or not.
   */
  setTools = (flag: boolean, notify: boolean = true): void => {
    this.state.set("tools", flag, notify);
  };

  /**
   * Enable or disable glass mode (overlay navigation)
   * @param flag - whether to enable glass mode
   * @param notify - whether to send notification or not.
   */
  setGlass = (flag: boolean, notify: boolean = true): void => {
    this.state.set("glass", flag, notify);
  };

  /**
   * Get default color of the edges.
   * @returns edgeColor value.
   */
  getEdgeColor(): number {
    return this.state.get("edgeColor");
  }

  /**
   * Set the default edge color
   * @param color - edge color (0xrrggbb)
   * @param notify - whether to send notification or not.
   */
  setEdgeColor = (color: number, notify: boolean = true): void => {
    this.state.set("edgeColor", color, notify);
    this.rendered.nestedGroup.setEdgeColor(color);
    this.update(this.updateMarker);
  };

  /**
   * Get default opacity.
   * @returns opacity value.
   */
  getOpacity(): number {
    return this.state.get("defaultOpacity");
  }

  /**
   * Set the default opacity
   * @param opacity - opacity (between 0.0 and 1.0)
   * @param notify - whether to send notification or not.
   */
  setOpacity = (opacity: number, notify: boolean = true): void => {
    this.state.set("defaultOpacity", opacity, notify);
    this.rendered.nestedGroup.setOpacity(opacity);
    this.update(this.updateMarker);
  };

  /**
   * Get whether tools are shown/hidden.
   * @returns tools value.
   */
  getTools(): boolean {
    return this.state.get("tools");
  }

  /**
   * Show/hide the CAD tools
   * @param flag - visibility flag
   * @param notify - whether to send notification or not.
   */
  showTools = (flag: boolean, notify: boolean = true): void => {
    this.state.set("tools", flag, notify);
    this.update(this.updateMarker);
  };

  // ---------------------------------------------------------------------------
  // Getters & Setters: Lighting & Materials
  // ---------------------------------------------------------------------------

  /**
   * Get intensity of ambient light.
   * @returns ambientLight value.
   */
  getAmbientLight(): number {
    return this.state.get("ambientIntensity");
  }

  /**
   * Set the intensity of ambient light.
   * @param val - the new ambient light intensity (0-4)
   * @param notify - whether to send notification or not.
   * @public
   */
  setAmbientLight = (val: number, notify: boolean = true): void => {
    if (!this.ready) return;
    val = Math.max(0, Math.min(4, val));
    this.state.set("ambientIntensity", val, notify);
    this.rendered.ambientLight.intensity = scaleLight(val);
    this.update(this.updateMarker);
  };

  /**
   * Get intensity of direct light.
   * @returns directLight value.
   */
  getDirectLight(): number {
    return this.state.get("directIntensity");
  }

  /**
   * Set the intensity of directional light.
   * @param val - the new direct light intensity (0-4)
   * @param notify - whether to send notification or not.
   * @public
   */
  setDirectLight = (val: number, notify: boolean = true): void => {
    if (!this.ready) return;
    val = Math.max(0, Math.min(4, val));
    this.state.set("directIntensity", val, notify);
    this.rendered.directLight.intensity = scaleLight(val);
    this.update(this.updateMarker);
  };

  /**
   * Retrieves the metalness value.
   *
   * @returns The current metalness value.
   */
  getMetalness = (): number => {
    return this.state.get("metalness");
  };

  /**
   * Sets the metalness value for the viewer and updates related properties.
   *
   * @param value - The metalness value to set (0-1).
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setMetalness = (value: number, notify: boolean = true): void => {
    value = Math.max(0, Math.min(1, value));
    this.state.set("metalness", value, notify);
    this.rendered.nestedGroup.setMetalness(value);
    this.update(this.updateMarker);
  };

  /**
   * Retrieves the roughness value.
   *
   * @returns The current roughness value.
   */
  getRoughness = (): number => {
    return this.state.get("roughness");
  };

  /**
   * Sets the roughness value for the viewer and updates related components.
   *
   * @param value - The roughness value to set (0-1).
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setRoughness = (value: number, notify: boolean = true): void => {
    value = Math.max(0, Math.min(1, value));
    this.state.set("roughness", value, notify);
    this.rendered.nestedGroup.setRoughness(value);
    this.update(this.updateMarker);
  };

  /**
   * Resets the material settings of the viewer to their default values.
   * Updates the metalness, roughness, ambient light intensity, and direct light intensity
   * based on the current material settings.
   */
  resetMaterial = (): void => {
    if (!this.materialSettings) return;
    this.setMetalness(this.materialSettings.metalness, true);
    this.setRoughness(this.materialSettings.roughness, true);
    this.setAmbientLight(this.materialSettings.ambientIntensity, true);
    this.setDirectLight(this.materialSettings.directIntensity, true);
  };

  // ---------------------------------------------------------------------------
  // Getters & Setters: Zebra Tool
  // ---------------------------------------------------------------------------

  enableZebraTool = (flag: boolean): void => {
    if (flag && !this._zebraSettingsApplied) {
      // Zebra init is deferred from render() to the FIRST activation per model (avoids
      // building a ZebraTool + CanvasTexture per ObjectGroup at load, when zebra is
      // off). Push the current state settings to the lazily-created ZebraTools so any
      // non-default settings (viewerOptions/API) are honored; their built-in defaults
      // already match the state defaults. The live setZebra* setters keep them in sync
      // afterwards, so this runs ONCE per model — not on every tree↔zebra toggle.
      const ng = this.rendered.nestedGroup;
      ng.setZebraCount(this.state.get("zebraCount"));
      ng.setZebraOpacity(this.state.get("zebraOpacity"));
      ng.setZebraDirection(this.state.get("zebraDirection"));
      ng.setZebraColorScheme(this.state.get("zebraColorScheme"));
      ng.setZebraMappingMode(this.state.get("zebraMappingMode"));
      this._zebraSettingsApplied = true;
    }
    this.rendered.nestedGroup.setZebra(flag);
    this.update(true, true);
    this.rendered.treeview.update();
  };

  /**
   * Sets the stripe count value for the viewer and updates related components.
   * @param value - The stripe count value to set.
   */
  setZebraCount = (value: number): void => {
    value = Math.max(2, Math.min(50, value));
    this.state.set("zebraCount", value);
    this.rendered.nestedGroup.setZebraCount(value);
    this.update(this.updateMarker);
  };

  /**
   * Sets the stripe opacity value for the viewer and updates related components.
   * @param value - The stripe opacity value to set.
   */
  setZebraOpacity = (value: number): void => {
    value = Math.max(0, Math.min(1, value));
    this.state.set("zebraOpacity", value);
    this.rendered.nestedGroup.setZebraOpacity(value);
    this.update(this.updateMarker);
  };

  /**
   * Sets the stripe direction value for the viewer and updates related components.
   * @param value - The stripe direction value to set.
   */
  setZebraDirection = (value: number): void => {
    value = Math.max(0, Math.min(90, value));
    this.state.set("zebraDirection", value);
    this.rendered.nestedGroup.setZebraDirection(value);
    this.update(this.updateMarker);
  };

  /**
   * Sets the stripe color scheme for the viewer and updates related components.
   * @param value - The color scheme ("blackwhite", "colorful", "grayscale").
   */
  setZebraColorScheme = (value: ZebraColorScheme): void => {
    this.state.set("zebraColorScheme", value);
    this.rendered.nestedGroup.setZebraColorScheme(value);
    this.update(this.updateMarker);
  };

  /**
   * Sets the stripe mapping mode for the viewer and updates related components.
   * @param value - The mapping mode ("reflection", "normal").
   */
  setZebraMappingMode = (value: ZebraMappingMode): void => {
    this.state.set("zebraMappingMode", value);
    this.rendered.nestedGroup.setZebraMappingMode(value);
    this.update(this.updateMarker);
  };

  /**
   * Resets zebra tool settings to defaults: count=9, opacity=1, direction=0,
   * colorScheme=blackwhite, mappingMode=reflection.
   */
  resetZebra = (): void => {
    this.setZebraCount(9);
    this.setZebraOpacity(1.0);
    this.setZebraDirection(0);
    this.setZebraColorScheme("blackwhite");
    this.setZebraMappingMode("reflection");
  };

  /**
   * Gets the current stripe count value.
   * @returns The stripe count (2-50).
   */
  getZebraCount = (): number => {
    return this.state.get("zebraCount");
  };

  /**
   * Gets the current stripe opacity value.
   * @returns The stripe opacity (0-1).
   */
  getZebraOpacity = (): number => {
    return this.state.get("zebraOpacity");
  };

  /**
   * Gets the current stripe direction value.
   * @returns The stripe direction in degrees (0-90).
   */
  getZebraDirection = (): number => {
    return this.state.get("zebraDirection");
  };

  /**
   * Gets the current stripe color scheme.
   * @returns The color scheme ("blackwhite", "colorful", "grayscale").
   */
  getZebraColorScheme = (): ZebraColorScheme => {
    return this.state.get("zebraColorScheme");
  };

  /**
   * Gets the current stripe mapping mode.
   * @returns The mapping mode ("reflection", "normal").
   */
  getZebraMappingMode = (): ZebraMappingMode => {
    return this.state.get("zebraMappingMode");
  };

  // ---------------------------------------------------------------------------
  // Getters & Setters: Studio Mode
  // ---------------------------------------------------------------------------

  /**
   * Sets the studio environment preset.
   * @param value - The environment name ("studio", "neutral", "outdoor", "none", or custom HDR URL).
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioEnvironment = (value: string, notify: boolean = true): void => {
    this.state.set("studioEnvironment", value, notify);
  };

  /**
   * Sets the studio environment intensity.
   * @param value - The environment intensity (0-3).
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioEnvIntensity = (value: number, notify: boolean = true): void => {
    value = Math.max(0, Math.min(3, value));
    this.state.set("studioEnvIntensity", value, notify);
  };

  /**
   * Sets the background mode for Studio mode.
   * @param value - The background mode ("grey", "white", "gradient", "environment", or "transparent").
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioBackground = (
    value: StudioBackground,
    notify: boolean = true,
  ): void => {
    this.state.set("studioBackground", value, notify);
  };

  /**
   * Sets the tone mapping mode for Studio mode.
   * @param value - The tone mapping mode ("neutral", "ACES", or "none").
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioToneMapping = (
    value: StudioToneMapping,
    notify: boolean = true,
  ): void => {
    this.state.set("studioToneMapping", value, notify);
  };

  /**
   * Sets the exposure value for Studio mode.
   * @param value - The exposure value (0-2).
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioExposure = (value: number, notify: boolean = true): void => {
    value = Math.max(0, Math.min(2, value));
    this.state.set("studioExposure", value, notify);
  };

  /**
   * Sets whether 4K environment maps are used (default: 2K).
   * @param value - True for 4K, false for 2K.
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudio4kEnvMaps = (value: boolean, notify: boolean = true): void => {
    this.state.set("studio4kEnvMaps", value, notify);
  };

  /**
   * Gets whether 4K environment maps are enabled.
   * @returns True for 4K, false for 2K.
   * @public
   */
  getStudio4kEnvMaps = (): boolean => {
    return this.state.get("studio4kEnvMaps");
  };

  /**
   * Sets the environment rotation for Studio mode.
   * @param value - The rotation in degrees (0-360).
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioEnvRotation = (value: number, notify: boolean = true): void => {
    this.state.set("studioEnvRotation", value, notify);
  };

  /**
   * Gets the current environment rotation for Studio mode.
   * @returns The rotation in degrees (0-360).
   * @public
   */
  getStudioEnvRotation = (): number => {
    return this.state.get("studioEnvRotation");
  };

  /**
   * Sets the texture mapping mode for Studio mode.
   * @param value - The texture mapping mode ("triplanar" or "parametric").
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioTextureMapping = (
    value: StudioTextureMapping,
    notify: boolean = true,
  ): void => {
    this.state.set("studioTextureMapping", value, notify);
  };

  /**
   * Gets the current texture mapping mode for Studio mode.
   * @returns The texture mapping mode ("triplanar" or "parametric").
   * @public
   */
  getStudioTextureMapping = (): StudioTextureMapping => {
    return this.state.get("studioTextureMapping");
  };

  /**
   * Gets the current studio environment preset.
   * @returns The environment name ("studio", "neutral", "outdoor", "none", or custom HDR URL).
   * @public
   */
  getStudioEnvironment = (): string => {
    return this.state.get("studioEnvironment");
  };

  /**
   * Gets the current studio environment intensity.
   * @returns The environment intensity (0-3).
   * @public
   */
  getStudioEnvIntensity = (): number => {
    return this.state.get("studioEnvIntensity");
  };

  /**
   * Gets the current background mode for Studio mode.
   * @returns The background mode ("grey", "white", "gradient", "environment", or "transparent").
   * @public
   */
  getStudioBackground = (): StudioBackground => {
    return this.state.get("studioBackground");
  };

  /**
   * Gets the current tone mapping mode for Studio mode.
   * @returns The tone mapping mode ("neutral", "ACES", or "none").
   * @public
   */
  getStudioToneMapping = (): StudioToneMapping => {
    return this.state.get("studioToneMapping");
  };

  /**
   * Gets the current exposure value for Studio mode.
   * @returns The exposure value (0-3).
   * @public
   */
  getStudioExposure = (): number => {
    return this.state.get("studioExposure");
  };

  /**
   * Sets the shadow intensity in Studio mode.
   * A value of 0 disables shadows; values > 0 enable them at that darkness.
   * @param value - The shadow intensity (0-1).
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioShadowIntensity = (value: number, notify: boolean = true): void => {
    value = Math.max(0, Math.min(1, value));
    this.state.set("studioShadowIntensity", value, notify);
  };

  /**
   * Gets the current shadow intensity in Studio mode.
   * @returns The shadow intensity (0-1). 0 means shadows are off.
   * @public
   */
  getStudioShadowIntensity = (): number => {
    return this.state.get("studioShadowIntensity");
  };

  /**
   * Sets the shadow softness in Studio mode.
   * Controls PCSS penumbra width (virtual light source size).
   * @param value - The shadow softness (0-1).
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioShadowSoftness = (value: number, notify: boolean = true): void => {
    value = Math.max(0, Math.min(1, value));
    this.state.set("studioShadowSoftness", value, notify);
  };

  /**
   * Gets the current shadow softness in Studio mode.
   * @returns The shadow softness (0-1).
   * @public
   */
  getStudioShadowSoftness = (): number => {
    return this.state.get("studioShadowSoftness");
  };

  /**
   * Sets the ambient occlusion intensity in Studio mode.
   * A value of 0 disables AO; values > 0 enable it at that intensity.
   * @param value - The AO intensity (0-3.0).
   * @param notify - Whether to notify about the changes.
   * @public
   */
  setStudioAOIntensity = (value: number, notify: boolean = true): void => {
    this.state.set("studioAOIntensity", value, notify);
  };

  /**
   * Gets the current ambient occlusion intensity in Studio mode.
   * @returns The AO intensity value (0.5-3.0).
   * @public
   */
  getStudioAOIntensity = (): number => {
    return this.state.get("studioAOIntensity");
  };

  /**
   * Returns whether Studio mode is currently active.
   * @returns True if Studio mode is active and the viewer has rendered content.
   * @public
   */
  get isStudioActive(): boolean {
    return this._studioManager.isActive;
  }

  /**
   * Get the ObjectGroup and path for the currently selected object in Studio mode.
   * Returns null if nothing is selected, Studio mode is inactive, or the
   * selection is a CompoundGroup (assembly node) rather than a leaf object.
   */
  getSelectedObjectGroup(): { object: ObjectGroup; path: string } | null {
    return this._studioManager.getSelectedObjectGroup();
  }

  /** Enter Studio mode. Called by display.ts switchToTab(). @internal */
  enterStudioMode = () => {
    // Hover preselection is disabled in Studio; drop any lingering CAD-mode
    // hover tint + status line so it doesn't persist into the presentation view.
    this.pickingController.clearHover();
    return this._studioManager.enterStudioMode();
  };

  /** Leave Studio mode. Called by display.ts switchToTab(). @internal */
  leaveStudioMode = () => this._studioManager.leaveStudioMode();

  /** Reset Studio settings to defaults. @public */
  resetStudio = () => this._studioManager.resetStudio();

  // ---------------------------------------------------------------------------
  // Camera State Getters & Setters
  // ---------------------------------------------------------------------------

  /**
   * Get ortho value as property (for ViewerLike interface compatibility).
   */
  get ortho(): boolean {
    return this._rendered?.camera.ortho ?? true;
  }

  /**
   * Get camera property. Throws if not rendered.
   */
  get camera(): Camera {
    return this.rendered.camera;
  }

  /**
   * Get nestedGroup property. Throws if not rendered.
   */
  get nestedGroup(): NestedGroup {
    return this.rendered.nestedGroup;
  }

  /**
   * Get clipping property. Throws if not rendered.
   */
  get clipping(): Clipping {
    return this.rendered.clipping;
  }

  /**
   * Get treeview property. Returns null if not rendered.
   */
  get treeview(): TreeView | null {
    return this._rendered?.treeview ?? null;
  }

  /**
   * Get orientationMarker property. Throws if not rendered.
   */
  get orientationMarker(): OrientationMarker {
    return this.rendered.orientationMarker;
  }

  /**
   * Get gridHelper property. Throws if not rendered.
   */
  get gridHelper(): Grid {
    return this.rendered.gridHelper;
  }

  /**
   * Get axesHelper property. Throws if not rendered.
   */
  get axesHelper(): AxesHelper {
    return this.rendered.axesHelper;
  }

  /**
   * Get scene property. Throws if not rendered.
   */
  get scene(): THREE.Scene {
    return this.rendered.scene;
  }

  /**
   * Get controls property. Throws if not rendered.
   */
  get controls(): Controls {
    return this.rendered.controls;
  }

  /**
   * Get ambientLight property. Throws if not rendered.
   */
  get ambientLight(): THREE.AmbientLight {
    return this.rendered.ambientLight;
  }

  /**
   * Get directLight property. Throws if not rendered.
   */
  get directLight(): THREE.DirectionalLight {
    return this.rendered.directLight;
  }

  /**
   * Get ortho value.
   * @returns ortho value.
   */
  getOrtho(): boolean {
    return this.rendered.camera.ortho;
  }

  /**
   * Set/unset camera's orthographic mode.
   * @param flag - whether to set orthographic mode or not.
   * @param notify - whether to send notification or not.
   */
  setOrtho(flag: boolean, notify: boolean = true): void {
    this.switchCamera(flag, notify);
  }

  /**
   * Set zscaling value.
   * @param value - scale factor.
   */
  setZscaleValue(value: number): void {
    this.rendered.nestedGroup.setZScale(value);
    this.zScale = value;
    // z-scale changes object transforms → geometry projects to different pixels; the
    // cadence in update() only diffs the camera, so invalidate the pick buffer here.
    this.idPicker?.setDirty();
    // world-space lengths/areas/coords change with z-scale → drop the hover cache.
    this.pickingController.invalidateHoverCache();
    this.update(true);
  }

  /**
   * Get zoom value.
   * @returns zoom value.
   * @public
   */
  getCameraZoom(): number {
    return this.rendered.camera.getZoom();
  }

  /**
   * Set zoom value.
   * @param val - float zoom value.
   * @param notify - whether to send notification or not.
   * @public
   */
  setCameraZoom(val: number, notify: boolean = true): void {
    this.rendered.camera.setZoom(val);
    this.rendered.controls.update();
    this.update(true, notify);
  }

  /**
   * Get the current camera position.
   * @returns camera position as 3 dim array [x,y,z].
   * @public
   */
  getCameraPosition(): number[] {
    return this.rendered.camera.getPosition().toArray();
  }

  /**
   * Set camera position.
   * @param position - camera position as 3 dim Array [x,y,z].
   * @param relative - flag whether the position is a relative (e.g. [1,1,1] for iso) or absolute point.
   * @param notify - whether to send notification or not.
   * @public
   */
  setCameraPosition(
    position: Vector3Tuple,
    relative: boolean = false,
    notify: boolean = true,
  ): void {
    this.rendered.camera.setPosition(position, relative);
    this.rendered.controls.update();
    this.update(true, notify);
  }

  /**
   * Get the current camera rotation as quaternion.
   * @returns camera rotation as 4 dim quaternion array [x,y,z,w].
   * @public
   */
  getCameraQuaternion(): QuaternionTuple {
    return toQuaternionTuple(this.rendered.camera.getQuaternion().toArray());
  }

  /**
   * Set camera rotation via quaternion.
   * @param quaternion - camera rotation as 4 dim quaternion array [x,y,z,w].
   * @param notify - whether to send notification or not.
   * @public
   */
  setCameraQuaternion(
    quaternion: QuaternionTuple,
    notify: boolean = true,
  ): void {
    this.rendered.camera.setQuaternion(quaternion);
    this.rendered.controls.update();
    this.update(true, notify);
  }

  /**
   * Get the current camera target.
   * @returns camera target as 3 dim array array [x,y,z].
   * @public
   */
  getCameraTarget(): Vector3Tuple {
    return toVector3Tuple(this.rendered.controls.getTarget().toArray());
  }

  /**
   * Set camera target.
   * @param target - camera target as THREE.Vector3 or [x, y, z] tuple.
   * @param notify - whether to send notification or not.
   * @public
   */
  setCameraTarget(
    target: THREE.Vector3 | Vector3Tuple,
    notify: boolean = true,
  ): void {
    // Convert tuple to Vector3 if needed
    const targetVec = Array.isArray(target)
      ? new THREE.Vector3(...target)
      : target;

    // Store current state
    const camera = this.rendered.camera.getCamera();
    const zoom = camera.zoom; // For orthographic cameras

    const offset = camera.position
      .clone()
      .sub(this.rendered.controls.getTarget());

    // Update position and target
    camera.position.copy(targetVec.clone().add(offset));
    camera.updateWorldMatrix(true, false);
    this.rendered.controls.getTarget().copy(targetVec);

    // Preserve zoom for orthographic cameras
    if (isOrthographicCamera(camera)) {
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
    }

    // Update controls
    this.rendered.controls.update();
    this.update(true, notify);
  }

  getCameraLocationSettings(): CameraLocationSettings {
    return {
      position: this.getCameraPosition(),
      quaternion: this.getCameraQuaternion(),
      target: this.getCameraTarget(),
      zoom: this.getCameraZoom(),
    };
  }

  setCameraLocationSettings(
    position: Vector3Tuple | null = null,
    quaternion: QuaternionTuple | null = null,
    target: Vector3Tuple | null = null,
    zoom: number | null = null,
    notify: boolean = true,
  ): void {
    if (position != null) {
      this.rendered.camera.setPosition(position, false);
    }
    if (quaternion != null && this.state.get("control") === "trackball") {
      this.rendered.camera.setQuaternion(quaternion);
    }
    if (target != null) {
      this.rendered.controls.setTarget(new THREE.Vector3(...target));
    }
    if (zoom != null) {
      this.rendered.camera.setZoom(zoom);
    }
    this.rendered.controls.update();
    this.update(true, notify);
  }

  // ---------------------------------------------------------------------------
  // Tree State Management
  // ---------------------------------------------------------------------------

  /**
   * Get states of all treeview leaves.
   * @returns object mapping paths to visibility states.
   * @public
   */
  getStates(): Record<string, VisibilityState> {
    if (!this._rendered) return {};
    return this._rendered.treeview.getStates();
  }

  /**
   * Get state of a treeview leaf for a path.
   * separator can be / or |
   * @param path - path of the object
   * @returns state value in the form of [mesh, edges] = [0/1, 0/1]
   * @public
   */
  getState(path: string): VisibilityState | null {
    if (!this._rendered) return null;
    const p = path.replaceAll("|", "/");
    return this._rendered.treeview.getState(p);
  }

  /**
   * Set states of treeview leaves.
   * @param states - states object mapping paths to visibility states.
   * @public
   */
  setStates = (states: Record<string, VisibilityState>): void => {
    if (!this._rendered) return;
    this._rendered.treeview.setStates(states);
  };

  // ---------------------------------------------------------------------------
  // Dynamic Part Management
  // ---------------------------------------------------------------------------

  /**
   * Build tree data from a Shapes object.
   * Mirrors ShapeRenderer._getTree() logic.
   */
  private _buildTreeData(shapes: Shapes): ShapeTreeData {
    const build = (parts: Shapes[]): ShapeTreeData => {
      const result: ShapeTreeData = {};
      for (const part of parts) {
        if (part.parts != null) {
          result[part.name] = build(part.parts);
        } else {
          result[part.name] = part.state as VisibilityState;
        }
      }
      return result;
    };
    const tree: ShapeTreeData = {};
    tree[shapes.name] = build(shapes.parts ?? []);
    return tree;
  }

  /**
   * Find the parent Shapes node and the parent's parts array for a given path.
   * @param path - Absolute path like "/root/group/part"
   * @returns The parent Shapes node, or null if not found.
   */
  private _findShapesParent(path: string): Shapes | null {
    if (!this.shapes) return null;
    const parts = path.split("/").filter(Boolean);
    // parts[0] is the root name, parent is everything except the last segment
    if (parts.length < 2) return null;
    const parentParts = parts.slice(0, -1);

    let current: Shapes = this.shapes;
    // The first segment should match the root
    if (current.name !== parentParts[0]) return null;

    for (let i = 1; i < parentParts.length; i++) {
      if (!current.parts) return null;
      const child = current.parts.find((p) => p.name === parentParts[i]);
      if (!child) return null;
      current = child;
    }
    return current;
  }

  /**
   * Rebuild the treeview from the current shapes data.
   * Preserves visibility states across the rebuild.
   */
  private _rebuildTreeView(): void {
    // Save visibility states before disposing the old tree
    const savedStates = this.rendered.treeview.getStates();

    // Rebuild tree data from this.shapes
    this.compactTree = this._buildTreeData(this.shapes!);
    this.tree = this.compactTree;

    // Dispose old treeview and create new one
    deepDispose(this.rendered.treeview);

    const treeview = new TreeView(
      this.tree,
      this.display.cadTreeScrollContainer,
      this.setObject,
      this.handlePick,
      this.update,
      this.notifyStates,
      this.getNodeColor,
      this.state.get("theme"),
      this.state.get("newTreeBehavior"),
      false,
      this.handleTreeHover,
      this.openTreeContextMenu,
    );
    this.rendered.treeview = treeview;

    this.display.clearCadTree();
    const t = treeview.create();
    this.display.addCadTree(t);
    treeview.render();

    // Restore visibility states (updates both tree model and 3D objects)
    this.rendered.treeview.setStates(savedStates);

    // Re-apply the current collapse state to the new tree
    const collapse = this.state.get("collapse") as CollapseState;
    if (collapse != null) {
      this.collapseNodes(collapse, false);
    }
  }

  /**
   * Apply current material/rendering settings to new objects in the group.
   * @param paths - The paths of the newly added objects.
   */
  private _applyCurrentSettings(paths: string[]): void {
    const nestedGroup = this.rendered.nestedGroup;
    for (const path of paths) {
      const obj = nestedGroup.groups[path];
      if (obj instanceof ObjectGroup) {
        obj.setTransparent(this.state.get("transparent"));
        obj.setBlackEdges(this.state.get("blackEdges"));
        obj.setMetalness(this.state.get("metalness"));
        obj.setRoughness(this.state.get("roughness"));
        obj.setPolygonOffset(2);
        if (nestedGroup.clipPlanes) {
          obj.setClipPlanes(nestedGroup.clipPlanes);
        }
        this._ghostSeeThrough([obj]);
      }
    }
  }

  /**
   * Add a part (leaf or subtree) to the scene under an existing parent.
   *
   * For a **leaf**, pass a Shapes object with `shape` set and `name`
   * as a plain name (no leading slash).  The absolute path is built as
   * `parentPath + "/" + partData.name`.
   *
   * For a **subtree**, pass a Shapes object with `parts` set and `id`
   * as a slash-prefixed relative tree (e.g. `"/shelf"`).  All `id`
   * fields in the tree are prefixed with `parentPath` before rendering.
   *
   * When adding many parts in a batch, pass `{ skipBounds: true }` to
   * defer the expensive bounds/clipping/treeview recomputation, then call
   * `updateBounds()` once after the loop.
   *
   * @param parentPath - Absolute path of the parent group
   *   (e.g. "/assembly").  Must already exist as a CompoundGroup.
   * @param partData - A Shapes object describing the part to add.
   * @param options - Optional settings.
   * @param options.skipBounds - When true, skip bounds/clipping/treeview
   *   update and re-render.  Caller must call `updateBounds()` afterwards.
   * @returns The absolute path of the added root element.
   * @throws If the viewer is not rendered, the parent doesn't exist,
   *   or the name/id already exists at that level.
   * @public
   */
  addPart(
    parentPath: string,
    partData: Shapes,
    options: { skipBounds?: boolean } = {},
  ): string {
    if (!this._rendered) {
      throw new Error("Viewer.render() must be called before addPart()");
    }
    // The collision index holds the parts and their geometry as they were.
    this._collisions = null;

    const nestedGroup = this.rendered.nestedGroup;

    // Validate parent exists and is a CompoundGroup
    const parentGroup = nestedGroup.groups[parentPath];
    if (!parentGroup || !isCompoundGroup(parentGroup)) {
      throw new Error(
        `Parent group not found or not a CompoundGroup: ${parentPath}`,
      );
    }

    const isTree = partData.parts != null && Array.isArray(partData.parts);

    // Build the absolute root path
    const path = isTree
      ? parentPath + partData.id // "/group1/group2" + "/shelf" → "/group1/group2/shelf"
      : parentPath + "/" + partData.name; // "/group1/group2" + "/" + "obj1"

    // Validate root doesn't already exist at this level
    if (nestedGroup.groups[path] != null) {
      throw new Error(`Part already exists: ${path}`);
    }

    // Rewrite ids to absolute paths
    if (isTree) {
      this._prefixIds(partData, parentPath);
    } else {
      partData.id = path;
    }

    // Update this.shapes tree
    const parentShapes = this._findShapesParent(path);
    if (!parentShapes) {
      throw new Error(`Parent not found in shapes data: ${parentPath}`);
    }
    if (!parentShapes.parts) {
      parentShapes.parts = [];
    }
    parentShapes.parts.push(partData);

    // Render the new part using existing NestedGroup methods
    if (isTree) {
      // Subtree with children - renderLoop handles it directly
      const newGroup = nestedGroup.renderLoop(partData);
      parentGroup.add(newGroup);
    } else {
      // Single leaf shape - wrap in temporary tree for renderLoop
      const wrapperId = `${path}/__addPart_tmp__`;
      const wrapper: Shapes = {
        version: partData.version,
        id: wrapperId,
        name: "__addPart_tmp__",
        loc: [
          [0, 0, 0],
          [0, 0, 0, 1],
        ],
        parts: [partData],
      };
      const wrapperGroup = nestedGroup.renderLoop(wrapper);
      // Move the rendered leaf from wrapper to actual parent
      const leafGroup = nestedGroup.groups[path]!;
      wrapperGroup.remove(leafGroup);
      parentGroup.add(leafGroup);
      // Clean up temporary wrapper
      delete nestedGroup.groups[wrapperId];
    }

    // Collect all new paths for settings application
    const newPaths = Object.keys(nestedGroup.groups).filter(
      (p) => p === path || p.startsWith(path + "/"),
    );
    this._applyCurrentSettings(newPaths);

    if (options.skipBounds) {
      this._treeNeedsRebuild = true;
      return path;
    }

    this._treeNeedsRebuild = true;
    this.updateBounds();

    return path;
  }

  /**
   * Recursively prefix all `id` fields in a Shapes tree.
   */
  private _prefixIds(shapes: Shapes, prefix: string): void {
    shapes.id = prefix + shapes.id;
    if (shapes.parts) {
      for (const part of shapes.parts) {
        this._prefixIds(part, prefix);
      }
    }
  }

  /**
   * Remove a part (leaf or subtree) from the scene by path.
   *
   * When removing many parts in a batch, pass `{ skipBounds: true }` to
   * defer the expensive bounds/clipping/treeview recomputation, then call
   * `updateBounds()` once after the loop.
   *
   * @param path - The absolute path of the part to remove
   *   (e.g., "/assembly/shelf_5").
   * @param options - Optional settings.
   * @param options.skipBounds - When true, skip bounds/clipping/treeview
   *   update and re-render.  Caller must call `updateBounds()` afterwards.
   * @throws If the viewer is not rendered or the path doesn't exist.
   * @public
   */
  removePart(path: string, options: { skipBounds?: boolean } = {}): void {
    if (!this._rendered) {
      throw new Error("Viewer.render() must be called before removePart()");
    }
    // The collision index holds the parts and their geometry as they were.
    this._collisions = null;

    const nestedGroup = this.rendered.nestedGroup;
    const group = nestedGroup.groups[path];
    if (!group) {
      throw new Error(`Part not found: ${path}`);
    }

    // Remove from Three.js scene graph
    if (group.parent) {
      group.parent.remove(group);
    }

    // Collect all paths in this subtree and remove from groups map
    const pathsToRemove = Object.keys(nestedGroup.groups).filter(
      (p) => p === path || p.startsWith(path + "/"),
    );
    for (const p of pathsToRemove) {
      delete nestedGroup.groups[p];
    }

    // Drop the removed subtree's id-picking registry + mesh-measure provider
    // entries so they don't accumulate across remove/add cycles. Ids are NOT
    // recycled, so surviving components keep their highlight-state texel.
    nestedGroup.registry.removeByPathPrefix(path);
    nestedGroup.meshGeometry.removeByPathPrefix(path);

    // Remove from this.shapes tree
    const parentShapes = this._findShapesParent(path);
    if (parentShapes && parentShapes.parts) {
      const name = path.substring(path.lastIndexOf("/") + 1);
      parentShapes.parts = parentShapes.parts.filter((p) => p.name !== name);
    }

    if (options.skipBounds) {
      // Defer disposal: keep materials alive so WebGL shader programs stay
      // cached.  Programs are reference-counted; disposing all materials of a
      // type deletes the compiled program, causing expensive recompilation
      // when addPart creates new materials.  Deferred groups are disposed in
      // updateBounds() after the render pass, when new materials already
      // share the programs.
      this._pendingDisposal.push(group);
      this._treeNeedsRebuild = true;
      return;
    }

    // Dispose the removed Three.js objects
    deepDispose(group);

    this._treeNeedsRebuild = true;
    this.updateBounds();
  }

  /**
   * Update an existing part's geometry.
   *
   * When the mesh topology is unchanged (same number of vertices, triangles,
   * and edge segments), buffers are updated in-place — no Three.js objects
   * are disposed or recreated.  When topology differs the method
   * automatically falls back to a batched `removePart` + `addPart`.
   *
   * Only leaf parts (ObjectGroups with `shapeGeometry`) are supported.
   * The part must already exist in the scene.
   *
   * When updating many parts in a batch, pass `{ skipBounds: true }` to
   * defer the expensive bounds/clipping recomputation, then call
   * `updateBounds()` once after the loop:
   *
   * ```ts
   * for (const p of parts) {
   *   viewer.updatePart(path, data, { skipBounds: true });
   * }
   * viewer.updateBounds();
   * ```
   *
   * @param path - The absolute path of the part to update
   *   (e.g., "/assembly/part").
   * @param partData - A Shapes object with the new `shape` data.
   *   The `shape.vertices`, `shape.normals`, `shape.triangles`, and
   *   `shape.edges` fields are used to update the geometry.
   *   Optionally `color`, `alpha`, and `loc` are synced into `this.shapes`.
   * @param options - Optional settings.
   * @param options.skipBounds - When true, skip bounds/clipping/explode-cache
   *   update and re-render.  Caller must call `updateBounds()` afterwards.
   * @throws If the viewer is not rendered, the path doesn't exist,
   *   or the target is not a leaf ObjectGroup with shape geometry.
   * @public
   */
  updatePart(
    path: string,
    partData: Shapes,
    options: { skipBounds?: boolean } = {},
  ): void {
    if (!this._rendered) {
      throw new Error("Viewer.render() must be called before updatePart()");
    }
    // The collision index holds the parts and their geometry as they were.
    this._collisions = null;

    const nestedGroup = this.rendered.nestedGroup;
    const group = nestedGroup.groups[path];
    if (!group) {
      throw new Error(`Part not found: ${path}`);
    }
    if (!isObjectGroup(group)) {
      throw new Error(`Part is not a leaf ObjectGroup: ${path}`);
    }
    if (!group.shapeGeometry) {
      throw new Error(
        `Part has no shape geometry (may be edges/vertices only): ${path}`,
      );
    }
    if (!partData.shape) {
      throw new Error("partData.shape is required for updatePart");
    }

    const shape = partData.shape;
    const geom = group.shapeGeometry;

    // --- Check whether topology is unchanged ---
    const flatLen = (
      data: number[] | number[][] | Float32Array | Uint32Array | undefined,
    ): number => {
      if (!data) return 0;
      if (data instanceof Float32Array || data instanceof Uint32Array)
        return data.length;
      if (Array.isArray(data) && data.length > 0 && Array.isArray(data[0]))
        return (data as number[][]).reduce((s, a) => s + a.length, 0);
      return (data as number[]).length;
    };

    const posAttr = geom.getAttribute("position") as THREE.BufferAttribute;
    const oldIndex = geom.getIndex();

    const sameVertices = posAttr.count === flatLen(shape.vertices) / 3;
    const sameTriangles =
      oldIndex != null && oldIndex.count === flatLen(shape.triangles);

    let sameEdges = true;
    if (group.edges && shape.edges) {
      if (isLineSegments2(group.edges)) {
        const edgeGeom = group.edges.geometry;
        const instanceCount =
          edgeGeom.getAttribute("instanceStart")?.count ?? 0;
        // LineSegmentsGeometry stores 1 instance per segment (2 points)
        sameEdges = instanceCount === flatLen(shape.edges) / 6;
      } else {
        const edgePosAttr = group.edges.geometry.getAttribute(
          "position",
        ) as THREE.BufferAttribute | null;
        sameEdges =
          edgePosAttr != null && edgePosAttr.count === flatLen(shape.edges) / 3;
      }
    }

    if (!sameVertices || !sameTriangles || !sameEdges) {
      // Topology changed — fall back to remove + add.
      // Visibility states are preserved by _rebuildTreeView() which is
      // triggered via updateBounds() (or the caller's updateBounds call
      // when skipBounds is true).
      const parentPath = path.substring(0, path.lastIndexOf("/"));
      this.removePart(path, { skipBounds: true });
      this.addPart(parentPath, partData, { skipBounds: true });
      if (!options.skipBounds) {
        this.updateBounds();
      }
      return;
    }

    // --- Topology matches — fast in-place buffer update ---

    // Helper: convert to typed arrays
    const toF32 = (
      data: number[] | number[][] | Float32Array,
    ): Float32Array => {
      if (data instanceof Float32Array) return data;
      if (Array.isArray(data) && data.length > 0 && Array.isArray(data[0])) {
        return new Float32Array((data as number[][]).flat());
      }
      return new Float32Array(data as number[]);
    };
    const toU32 = (data: number[] | number[][] | Uint32Array): Uint32Array => {
      if (data instanceof Uint32Array) return data;
      if (Array.isArray(data) && data.length > 0 && Array.isArray(data[0])) {
        return new Uint32Array((data as number[][]).flat());
      }
      return new Uint32Array(data as number[]);
    };

    // Step 1: Update face geometry buffers (in-place, counts match)
    const newPositions = toF32(shape.vertices);
    const newNormals = toF32(shape.normals);
    const newTriangles = toU32(shape.triangles);

    (posAttr.array as Float32Array).set(newPositions);
    posAttr.needsUpdate = true;
    const normAttr = geom.getAttribute("normal") as THREE.BufferAttribute;
    (normAttr.array as Float32Array).set(newNormals);
    normAttr.needsUpdate = true;
    (oldIndex!.array as Uint32Array).set(newTriangles);
    oldIndex!.needsUpdate = true;

    geom.computeBoundingBox();
    geom.computeBoundingSphere();

    // Step 2: Update edge geometry (in-place, counts match)
    if (group.edges && shape.edges && shape.edges.length > 0) {
      const newEdgePositions = toF32(shape.edges);
      if (isLineSegments2(group.edges)) {
        const startAttr = group.edges.geometry.getAttribute("instanceStart");
        if (startAttr && "data" in startAttr) {
          const buffer = (startAttr as THREE.InterleavedBufferAttribute).data;
          (buffer.array as Float32Array).set(newEdgePositions);
          buffer.needsUpdate = true;
        } else {
          group.edges.geometry.setPositions(newEdgePositions);
        }
        group.edges.geometry.computeBoundingBox();
        group.edges.geometry.computeBoundingSphere();
      } else {
        const edgeGeom = group.edges.geometry;
        const edgePosAttr = edgeGeom.getAttribute(
          "position",
        ) as THREE.BufferAttribute;
        (edgePosAttr.array as Float32Array).set(newEdgePositions);
        edgePosAttr.needsUpdate = true;
        edgeGeom.computeBoundingBox();
        edgeGeom.computeBoundingSphere();
      }
    }

    // Step 3: Sync this.shapes data
    const parentShapes = this._findShapesParent(path);
    if (parentShapes && parentShapes.parts) {
      const name = path.substring(path.lastIndexOf("/") + 1);
      const entry = parentShapes.parts.find((p) => p.name === name);
      if (entry) {
        entry.shape = shape;
        if (partData.color !== undefined) entry.color = partData.color;
        if (partData.alpha !== undefined) entry.alpha = partData.alpha;
        if (partData.loc !== undefined) entry.loc = partData.loc;
      }
    }

    // Step 4: Update bounds or defer
    if (options.skipBounds) {
      return;
    }

    this.updateBounds();
  }

  /**
   * Recompute scene bounds, camera far plane, clipping stencils, and
   * re-render.  Call this once after a batch of
   * `addPart`, `removePart`, or `updatePart` calls that used
   * `{ skipBounds: true }`.
   *
   * If parts were added or removed in the batch, the navigation treeview
   * is also rebuilt automatically.
   *
   * @public
   */
  updateBounds(): void {
    if (!this._rendered) {
      throw new Error("Viewer.render() must be called before updateBounds()");
    }

    const nestedGroup = this.rendered.nestedGroup;

    // Recompute bounding box from current geometry
    nestedGroup.bbox = null;
    this.bbox = nestedGroup.boundingBox();

    const center = new THREE.Vector3();
    this.bbox.getCenter(center);
    this.bb_max = this.bbox.max_dist_from_center();
    this.bb_radius = Math.max(
      this.bbox.boundingSphere().radius,
      center.length(),
    );

    // Always update camera far plane and distance (cheap)
    this.rendered.camera.updateFarPlane(this.bb_radius);
    this.rendered.camera.updateCameraDistance(this.bb_radius);

    // Keep the pick depth bias scaled to the (possibly changed) scene bounds.
    this.idPicker?.setSceneRadius(this.bb_radius);

    // Update controls reset location to current bbox center so that
    // reset() frames the updated geometry, not the original.
    // Shift both target and position by the same offset to preserve
    // the viewing direction and distance.
    const loc = this.rendered.controls.getResetLocation();
    const offset = loc.position0.clone().sub(loc.target0);
    loc.target0.set(...this.bbox.center());
    loc.position0.copy(loc.target0).add(offset);
    this.rendered.controls.setResetLocation(
      loc.target0,
      loc.position0,
      loc.quaternion0,
      loc.zoom0,
    );

    // Only rebuild stencils if geometry grew beyond the region that stencils
    // were last built for.  Shrinking geometry still fits within existing
    // stencils, so skip the expensive rebuild in that case.
    const newCSize =
      1.1 *
      Math.max(
        Math.abs(this.bbox.min.length()),
        Math.abs(this.bbox.max.length()),
      );
    if (newCSize > this._stencilCSize + 1e-6) {
      this._stencilCSize = newCSize;
      const clipping = this.rendered.clipping;
      clipping.rebuildStencils(this.bbox.center(), 2 * newCSize);
      nestedGroup.setClipPlanes(clipping.clipPlanes);
      this.display.setSliderLimits(newCSize);
    }

    // Rebuild treeview if parts were added or removed in this batch
    if (this._treeNeedsRebuild) {
      this._treeNeedsRebuild = false;
      this._rebuildTreeView();
    }

    // A part was added/updated/removed: geometry and component ids changed but the
    // camera didn't, so the pick-buffer dirty cadence won't catch it. Force a pick
    // re-render, grow the highlight state texture to cover newly registered ids
    // (else added parts can't tint on hover/select), and drop hover-status caches
    // that may name a removed/changed part.
    this.idPicker?.setDirty();
    nestedGroup.highlight?.resize(nestedGroup.registry.maxId);
    this.pickingController.invalidateHoverCache();

    // Re-render
    this.update(this.updateMarker);

    // Flush deferred disposal: now that new materials have been rendered
    // (and share compiled shader programs), dispose the old objects safely.
    if (this._pendingDisposal.length > 0) {
      for (const obj of this._pendingDisposal) {
        deepDispose(obj);
      }
      this._pendingDisposal = [];
    }
  }

  /**
   * Pre-size the clipping stencil region so that all future `updatePart` /
   * `updateBounds` calls whose geometry stays within `bb` will never trigger
   * an expensive `rebuildStencils`.
   *
   * Call this once before a series of updates when the maximum extent of the
   * geometry is known upfront (e.g. the parameter range of a slider).
   *
   * @param bb - The maximum bounding box that geometry will ever occupy.
   */
  ensureStencilSize(bb: BoundingBoxFlat): void {
    if (!this._rendered) {
      throw new Error(
        "Viewer.render() must be called before ensureStencilSize()",
      );
    }

    const min = new THREE.Vector3(bb.xmin, bb.ymin, bb.zmin);
    const max = new THREE.Vector3(bb.xmax, bb.ymax, bb.zmax);
    const center = new THREE.Vector3().addVectors(min, max).multiplyScalar(0.5);

    const requiredCSize =
      1.1 * Math.max(Math.abs(min.length()), Math.abs(max.length()));

    if (requiredCSize > this._stencilCSize + 1e-6) {
      this._stencilCSize = requiredCSize;
      const clipping = this.rendered.clipping;
      const nestedGroup = this.rendered.nestedGroup;
      clipping.rebuildStencils(
        [center.x, center.y, center.z] as [number, number, number],
        2 * requiredCSize,
      );
      nestedGroup.setClipPlanes(clipping.clipPlanes);
      this.display.setSliderLimits(requiredCSize);
    }
  }

  // ---------------------------------------------------------------------------
  // UI sensitivity
  // ---------------------------------------------------------------------------

  /**
   * Get zoom speed.
   * @returns zoomSpeed value.
   */
  getZoomSpeed(): number {
    return this.state.get("zoomSpeed");
  }

  /**
   * Set zoom speed.
   * @param val - the new zoom speed
   * @param notify - whether to send notification or not.
   */
  setZoomSpeed = (val: number, notify: boolean = true): void => {
    this.state.set("zoomSpeed", val, notify);
    this.rendered.controls.setZoomSpeed(val);
  };

  /**
   * Get panning speed.
   * @returns pan speed value.
   */
  getPanSpeed(): number {
    return this.state.get("panSpeed");
  }

  /**
   * Set pan speed.
   * @param val - the new pan speed
   * @param notify - whether to send notification or not.
   */
  setPanSpeed = (val: number, notify: boolean = true): void => {
    this.state.set("panSpeed", val, notify);
    this.rendered.controls.setPanSpeed(val);
  };

  /**
   * Get rotation speed.
   * @returns rotation speed value.
   */
  getRotateSpeed(): number {
    return this.state.get("rotateSpeed");
  }

  /**
   * Set rotation speed.
   * @param val - the new rotation speed.
   * @param notify - whether to send notification or not.
   */
  setRotateSpeed = (val: number, notify: boolean = true): void => {
    this.state.set("rotateSpeed", val, notify);
    this.rendered.controls.setRotateSpeed(val);
  };

  /**
   * Get holroyd (non-tumbling) trackball mode.
   * @returns holroyd flag.
   */
  getHolroyd(): boolean {
    return this.state.get("holroyd");
  }

  /**
   * Set holroyd (non-tumbling) trackball mode.
   * When false, uses standard Three.js TrackballControls behavior.
   * @param flag - whether to enable holroyd mode.
   * @param notify - whether to send notification or not.
   */
  setHolroyd = (flag: boolean, notify: boolean = true): void => {
    const changed = this.state.get("holroyd") !== flag;
    // Controls first: with orbit controls this throws, and then neither the state
    // nor the host must see a change that did not happen.
    this.rendered.controls.setHolroydTrackball(flag);
    this.state.set("holroyd", flag, notify);
    if (changed) this.display.showControlChange("mode", flag);
  };

  /**
   * Get cursor pivot mode.
   * @returns cursor pivot flag.
   */
  getCursorPivot(): boolean {
    return this.state.get("cursorPivot");
  }

  /**
   * Set cursor pivot mode: a rotate drag turns around the point under the cursor,
   * or around the centre of the visible objects when it starts on the background.
   * When off, rotation is around the target, as before, and shift+meta double-click
   * sets the camera target again.
   * @param flag - whether to enable cursor pivot mode.
   * @param notify - whether to send notification or not.
   */
  setCursorPivot = (flag: boolean, notify: boolean = true): void => {
    const changed = this.state.get("cursorPivot") !== flag;
    this.state.set("cursorPivot", flag, notify);
    this.rendered.controls.setCursorPivot(flag, this._pickPivot);
    this.display.showCameraTargetHelp(!flag);
    if (changed) this.display.showControlChange("rotate", flag);
  };

  /**
   * Get zoom to cursor mode.
   * @returns zoom to cursor flag.
   */
  getZoomToCursor(): boolean {
    return this.state.get("zoomToCursor");
  }

  /**
   * Set zoom to cursor mode: the wheel, trackpad pinch and middle-button drag zoom
   * towards the cursor. When off, they zoom towards the centre of the view, as before.
   * @param flag - whether to enable zoom to cursor mode.
   * @param notify - whether to send notification or not.
   */
  setZoomToCursor = (flag: boolean, notify: boolean = true): void => {
    const changed = this.state.get("zoomToCursor") !== flag;
    this.state.set("zoomToCursor", flag, notify);
    this.rendered.controls.setZoomToCursor(flag);
    if (changed) this.display.showControlChange("zoom", flag);
  };

  /**
   * Get the shape filter: which topology hover and clicks pick.
   * @returns "none" (all), "vertex", "edge", "face" or "solid".
   */
  getShapeFilter(): ShapeFilter {
    return this.state.get("shapeFilter");
  }

  /**
   * Set the shape filter, as the dropdown and the keys a, v, e, f, s do. A new model
   * resets it to "none".
   * @param filter - "none" (all), "vertex", "edge", "face" or "solid".
   * @param notify - whether to send notification or not.
   */
  setShapeFilter = (filter: ShapeFilter, notify: boolean = true): void => {
    if (!isShapeFilter(filter)) {
      throw new Error(
        `Unknown shape filter "${String(filter)}", use one of ${SHAPE_FILTERS.join(", ")}`,
      );
    }
    this.state.set("shapeFilter", filter, notify);
    this.display.shapeFilterDropDownMenu.select(filter);
  };

  /**
   * The pivot for a rotate drag: the point under the cursor on the model, else the
   * centre of the visible objects' box, wherever that is on screen. A drag on the
   * background must not turn around the target, which every pivot rotation moves
   * along with it. With nothing visible, `null` rotates around the target.
   */
  private _pickPivot = (
    clientX: number,
    clientY: number,
  ): THREE.Vector3 | null => {
    const point = this.pickingController.pointAt(clientX, clientY);
    if (point !== null) return point;
    const bbox = this._visibleBox();
    if (bbox.isEmpty()) return null;
    return new THREE.Vector3(...bbox.center());
  };

  /** The box around the visible objects, empty when none is visible. */
  private _visibleBox(): BoundingBox {
    const groups = this.rendered.nestedGroup.groups;
    const bbox = new BoundingBox();
    for (const path in groups) {
      const obj = groups[path];
      if (obj instanceof ObjectGroup && obj.getVisibility()) {
        bbox.expandByObject(obj);
      }
    }
    return bbox;
  }

  /**
   * Navigate with a 3Dconnexion SpaceMouse. The viewer connects to the local
   * SpaceMouse driver at wss://127.51.68.120:8181 the way 3Dconnexion's web
   * client (Onshape's) does: spacenav-ws on Linux; 3DxWare's nl-proxy listens
   * there too. The driver moves the camera and the viewer renders each
   * committed update; without a driver the viewer retries in the background.
   * @param flag - whether to connect to the driver.
   * @param options - another driver address, see {@link SpaceMouseOptions}.
   * @public
   */
  setSpaceMouse(flag: boolean, options: SpaceMouseOptions = {}): void {
    this._spaceMouse?.dispose();
    this._spaceMouse = null;
    if (!flag) return;
    this._spaceMouse = new SpaceMouse(
      {
        getView: () =>
          this._rendered !== null && this.ready
            ? {
                camera: this._rendered.camera,
                controls: this._rendered.controls,
              }
            : null,
        getVisibleBox: () => {
          if (this._rendered === null) return null;
          const box = this._visibleBox();
          return box.isEmpty() ? null : box;
        },
        pickCenter: () => {
          const rect = this.renderer.domElement.getBoundingClientRect();
          return this.pickingController.pointAt(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
        },
        render: () => {
          if (!this.hasAnimationLoop) this.update(this.updateMarker);
        },
      },
      options,
    );
  }

  private _onDragStart = (): void => {
    this._dragActive = true;
  };

  private _onDragEnd = (): void => {
    this._dragActive = false;
    if (this._pivotMarkerDrawn) this.update(this.updateMarker);
  };

  /**
   * Draw the pivot sphere during a rotate drag around a pivot (see
   * {@link _pickPivot}). It has {@link PIVOT_MARKER_SCALE} of the size of the
   * measure tool's zero-distance dot: that dot's world radius shrinks with 1 / zoom,
   * which keeps its size on screen at the target, and the ratio of the pixel sizes
   * at the pivot and at the target gives it that size at the pivot's depth (the
   * ratio is 1 for an orthographic camera).
   */
  private _renderPivotMarker(): void {
    const pivot = this._dragActive ? this.rendered.controls.getPivot() : null;
    if (pivot === null) {
      this._pivotMarkerDrawn = false;
      return;
    }
    const camera = this.rendered.camera.getCamera();
    const width = this.state.get("cadWidth");
    const height = this.state.get("height");
    const target = this.rendered.controls.getTarget();
    const radius =
      ((PIVOT_MARKER_SCALE *
        dotRadius(measureConeLength(this.bb_radius, width, height))) /
        this.rendered.camera.getZoom()) *
      (worldPerPixel(camera, pivot, height) /
        worldPerPixel(camera, target, height));
    this.rendered.pivotMarker.render(this.renderer, camera, pivot, radius);
    this._pivotMarkerDrawn = true;
  }

  // ---------------------------------------------------------------------------
  // Clipping Planes
  // ---------------------------------------------------------------------------

  /**
   * Get intersection mode.
   * @returns clip intersection value.
   */
  getClipIntersection(): boolean {
    return this.state.get("clipIntersection");
  }

  /**
   * Set the clipping mode to intersection mode
   * @param flag - whether to use intersection mode
   * @param notify - whether to send notification or not.
   */
  setClipIntersection = (flag: boolean, notify: boolean = true): void => {
    if (flag == null || !this.ready) return;

    this.state.set("clipIntersection", flag, notify);
    this.rendered.nestedGroup.setClipIntersection(flag);

    const clipPlanes = flag
      ? this.rendered.clipping.reverseClipPlanes
      : this.rendered.clipping.clipPlanes;

    for (const child of this.rendered.nestedGroup.rootGroup!.children) {
      if (child.name === "PlaneMeshes") {
        for (const capPlane of child.children) {
          if (!isIndexedMesh(capPlane)) continue;
          if (!isClippableMaterial(capPlane.material)) continue;
          capPlane.material.clippingPlanes = clipPlanes!.filter(
            (_: THREE.Plane, j: number) => j !== capPlane.index,
          );
        }
      }
    }

    for (const child of this.rendered.scene.children) {
      if (child.name === "PlaneHelpers") {
        for (const helper of child.children[0].children) {
          if (!isIndexedMesh(helper)) continue;
          if (!isClippableMaterial(helper.material)) continue;
          helper.material.clippingPlanes = clipPlanes!.filter(
            (_: THREE.Plane, j: number) => j !== helper.index,
          );
        }
      }
    }

    this.update(this.updateMarker);
  };

  /**
   * Get whether the clipping caps color status
   * @returns color caps value (object color (true) or RGB (false)).
   */
  getObjectColorCaps = (): boolean => {
    return this._rendered?.clipping.getObjectColorCaps() ?? false;
  };

  /**
   * Toggle the clipping caps color between object color and RGB
   * @param flag - whether to use intersection mode
   * @param notify - whether to send notification or not.
   */
  setClipObjectColorCaps = (flag: boolean, notify: boolean = true): void => {
    if (flag == null || !this.ready) return;
    this.state.set("clipObjectColors", flag, notify);
    this.rendered.clipping.setObjectColorCaps(flag);
    this.update(this.updateMarker);
  };

  /**
   * Get clipping plane state.
   * @returns clip plane visibility value.
   */
  getClipPlaneHelpers(): boolean {
    return this.state.get("clipPlaneHelpers");
  }

  /**
   * Show/hide clip plane helpers
   * @param flag - whether to show clip plane helpers
   * @param notify - whether to send notification or not.
   */
  setClipPlaneHelpers = (flag: boolean, notify: boolean = true): void => {
    if (flag == null || !this.ready) return;

    this.state.set("clipPlaneHelpers", flag, notify);
    // Only show plane helpers if flag is true AND the Sections tool is open
    this.rendered.clipping.planeHelpers!.visible =
      flag && this.display.sectionToolOpen;

    this.update(this.updateMarker);
  };

  /**
   * Get clipping plane state.
   * @param index - index of the normal: 0, 1 ,2
   * @returns clip plane visibility value.
   */
  getClipNormal(index: ClipIndex): Vector3Tuple {
    return toVector3Tuple(this.clipNormals[index].toArray());
  }

  /**
   * Set the normal at index to a given normal
   * @param index - index of the normal: 0, 1 ,2
   * @param normal - 3 dim array representing the normal
   * @param value - value of the slider, if given
   * @param notify - whether to send notification or not.
   */
  setClipNormal(
    index: ClipIndex,
    normal: Vector3Tuple | null,
    value: number | null = null,
    notify: boolean = true,
  ): void {
    // Require a real [x,y,z] tuple: `normal == null` alone let a non-array value
    // (e.g. a malformed clip_normal forwarded by an embedder) reach the spread
    // below and throw "Spread syntax requires ...iterable".
    if (!Array.isArray(normal) || !this.ready) return;
    const normal1 = new THREE.Vector3(...normal).normalize();
    this.clipNormals[index] = normal1;

    // Update state (triggers auto-notification for clipNormal)
    const normalKeys = ["clipNormal0", "clipNormal1", "clipNormal2"] as const;
    this.state.set(normalKeys[index], normal1, notify);

    this.rendered.clipping.setNormal(index, normal1);
    this.rendered.clipping.setConstant(index, this.gridSize / 2);
    if (value == null) value = this.gridSize / 2;
    // setClipSlider will handle its own state update and notification
    this.setClipSlider(index, value, notify);

    this.rendered.nestedGroup.setClipPlanes(this.rendered.clipping.clipPlanes);

    this.update(this.updateMarker);
  }

  /**
   * Set the normal at index to the current viewing direction
   * @param index - index of the normal: 0, 1 ,2
   * @param notify - whether to send notification or not.
   */
  setClipNormalFromPosition = (
    index: ClipIndex,
    notify: boolean = true,
  ): void => {
    if (!this.ready) return;
    const cameraPosition = this.rendered.camera.getPosition().clone();
    const normal = toVector3Tuple(
      cameraPosition
        .sub(this.rendered.controls.getTarget())
        .normalize()
        .negate()
        .toArray(),
    );
    this.setClipNormal(index, normal, null, notify);
  };

  /**
   * Get clipping slider value.
   * @param index - index of the normal: 0, 1 ,2
   * @returns clip slider value.
   */
  getClipSlider = (index: 0 | 1 | 2): number => {
    const keys = ["clipSlider0", "clipSlider1", "clipSlider2"] as const;
    return this.state.get(keys[index]);
  };

  /**
   * Set clipping slider value and update the clipping plane.
   * @param index - index of the normal: 0, 1 ,2
   * @param value - value for the clipping slider
   * @param notify - whether to send notification or not.
   */
  setClipSlider = (
    index: 0 | 1 | 2,
    value: number,
    notify: boolean = true,
  ): void => {
    if (value === -1 || value == null) return;

    const keys = ["clipSlider0", "clipSlider1", "clipSlider2"] as const;
    this.state.set(keys[index], value, notify);

    // Also update the 3D clipping plane (consistent with other setters)
    if (this.ready) {
      this.rendered.clipping.setConstant(index, value);
      this.update(this.updateMarker);
    }
  };

  /**
   * Resets clip planes to default normals and slider positions.
   * Normals reset to -X, -Y, -Z; sliders to gridSize/2; checkboxes unchecked.
   */
  resetClip = (): void => {
    if (!this.ready) return;
    const mid = this.gridSize / 2;
    this.setClipNormal(0, [-1, 0, 0], mid, true);
    this.setClipNormal(1, [0, -1, 0], mid, true);
    this.setClipNormal(2, [0, 0, -1], mid, true);
    this.setClipIntersection(false, true);
    this.setClipObjectColorCaps(false, true);
    this.setClipPlaneHelpers(false, true);
  };

  // ---------------------------------------------------------------------------
  // Image Export
  // ---------------------------------------------------------------------------

  /**
   * Replace CadView with an inline png image of the canvas.
   *
   * Note: Only the canvas will be shown, no tools and orientation marker
   */
  pinAsPng = (): void => {
    const screenshot = this.getImage("screenshot");
    screenshot.then((data: ImageResult) => {
      if (typeof data.dataUrl !== "string") {
        logger.error("Screenshot dataUrl is not a string");
        return;
      }
      const image = document.createElement("img");
      image.width = this.state.get("cadWidth");
      image.height = this.state.get("height");
      image.src = data.dataUrl;
      if (this.pinAsPngCallback == null) {
        // default, replace the viewer with the image
        this.display.replaceWithImage(image);
      }
    });
  };

  /**
   * An image of the model, rendered with a camera of its own, so the user's
   * camera and view stay as they are (the user never sees the capture frame: it
   * is rendered, read and replaced by the user's view in one task). The camera
   * looks from a preset `view` or a `direction` at the model's centre, or at the
   * centre of `fit`, and frames it like the preset view buttons do, times `zoom`;
   * with `view: "current"` it is a copy of the user's camera. The image shows the
   * user's visibility, selection, agent marks and pick box; no hover,
   * orientation marker, pivot sphere or measurement overlay. Clip planes only
   * with `clip: true`, for "current" unless `clip: false`. Explode and a started
   * animation are not undone: `displaced` says so.
   * @param options - view or direction, fit, zoom, projection, clipping.
   * @returns the image (PNG data URL at canvas size), the camera and `displaced`.
   * @throws for an unknown view, a zero direction, a zoom that is not positive,
   *   an unknown `fit` path, or before a model is shown.
   */
  captureView = async (
    options: CaptureViewOptions,
  ): Promise<CaptureViewResult> => {
    if (!this.ready) {
      throw new Error("Viewer.render() must be called before captureView()");
    }
    if (options.view === "current") {
      return this._captureCurrent(options);
    }
    const view = options.direction === undefined ? options.view : undefined;
    if (options.direction === undefined && !isCameraDirection(view)) {
      throw new Error(
        `Unknown view "${String(view)}", use one of ${CAMERA_DIRECTIONS.join(", ")}, "current", or a direction`,
      );
    }
    const direction =
      options.direction === undefined
        ? null
        : new THREE.Vector3(...options.direction);
    if (direction !== null && !(direction.length() > 0)) {
      throw new Error(
        `The direction ${JSON.stringify(options.direction)} has no length`,
      );
    }
    if (options.zoom !== undefined && !(options.zoom > 0)) {
      throw new Error(`The zoom ${String(options.zoom)} is not positive`);
    }
    const ortho = options.ortho ?? this.rendered.camera.ortho;

    // The model's centre, as the preset view buttons aim (presetCamera), not
    // the reset target: a host that keeps the camera carries the previous
    // model's target over into it.
    let target = new THREE.Vector3(...this.bbox!.center());
    let zoom = options.zoom ?? 1;
    if (options.fit !== undefined && options.fit.length > 0) {
      const sphere = this._fitBox(options.fit).getBoundingSphere(
        new THREE.Sphere(),
      );
      target = sphere.center;
      // At zoom 1 the camera frames a sphere of the scene's radius
      // (Camera: the ortho frustum and the perspective distance both scale
      // with it), so this frames the fitted sphere the same way. A point or a
      // tiny component is framed at 1/50 of the scene's radius.
      zoom *= this.bb_radius / Math.max(sphere.radius, this.bb_radius / 50);
    }

    const capture = new Camera(
      this.state.get("cadWidth"),
      this.state.get("height"),
      this.bb_radius,
      target.toArray(),
      ortho,
      this.state.get("up"),
    );
    if (direction === null) {
      capture.presetCamera(view as CameraDirection, zoom);
    } else {
      capture.viewFrom(direction, zoom);
    }
    const camera = capture.getCamera();
    camera.updateMatrixWorld();
    zoom = capture.getZoom();
    const dataUrl = this._renderCapture(camera, zoom, options.clip === true);
    return {
      dataUrl,
      camera: {
        view: direction === null ? (view as CameraDirection) : null,
        ortho,
        position: camera.position.toArray(),
        target: target.toArray(),
        up: camera.up.toArray(),
        zoom,
      },
      displaced: this._displacement(),
    };
  };

  /**
   * `captureView({ view: "current" })`: what the user sees, through a copy of
   * the user's camera, so the image is the user's view without what only the
   * person at the screen needs (hover, orientation marker, pivot sphere,
   * measure overlay). Clipping as the user sees it unless `clip: false`.
   */
  private _captureCurrent(options: CaptureViewOptions): CaptureViewResult {
    if (
      options.direction !== undefined ||
      options.fit !== undefined ||
      options.zoom !== undefined ||
      options.ortho !== undefined
    ) {
      throw new Error(
        "view current is the user's camera as it is: no direction, fit, zoom or ortho",
      );
    }
    const user = this.rendered.camera;
    const camera = user.getCamera().clone();
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();
    const zoom = user.getZoom();
    const dataUrl = this._renderCapture(camera, zoom, options.clip !== false);
    return {
      dataUrl,
      camera: {
        view: "current",
        ortho: user.ortho,
        position: camera.position.toArray(),
        target: this.rendered.controls.getTarget().toArray(),
        up: camera.up.toArray(),
        zoom,
      },
      displaced: this._displacement(),
    };
  }

  /**
   * The world box of the components and objects `paths` name, where they are
   * shown (explode and animation included), for `captureView`'s `fit`. A
   * component is boxed from its mesh points, as the double-click pick box is
   * (`componentProxy`); an object from its group.
   * @throws naming the paths that are neither.
   */
  private _fitBox(paths: string[]): BoundingBox {
    const nestedGroup = this.rendered.nestedGroup;
    const box = new BoundingBox();
    const unknown: string[] = [];
    for (const path of paths) {
      const found = nestedGroup.meshGeometry.componentPoints(path);
      if (found !== null) {
        const proxy = new ComponentProxy(found.points, found.object);
        box.union(new BoundingBox().setFromObject(proxy, true));
        proxy.dispose();
        continue;
      }
      const group = nestedGroup.groups[path];
      if (group != null) {
        box.union(new BoundingBox().setFromObject(group, true));
      } else {
        unknown.push(path);
      }
    }
    if (unknown.length > 0) {
      throw new Error(`Unknown paths to fit: ${unknown.join(", ")}`);
    }
    return box;
  }

  /**
   * Render one frame with `camera` instead of the user's, read it, and render the
   * user's view again, all in one task, so the capture frame is never shown. What
   * follows the user's camera in `update()` (light, clip culling, grid, Studio
   * composer and environment background) follows `camera` for that frame. Hover
   * and, unless `clip`, clipping (the renderer flag, the cap plane meshes and the
   * plane helpers) are off for it and restored afterwards.
   */
  private _renderCapture(
    camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    zoom: number,
    clip: boolean,
  ): string {
    const rendered = this.rendered;
    const clipping = rendered.clipping;
    const userCamera = rendered.camera.getCamera();
    const width = this.state.get("cadWidth");
    const height = this.state.get("height");
    const studio = this._studioManager.hasComposer;
    const localClipping = this.renderer.localClippingEnabled;
    const planesVisible = clipping.planesVisible;
    const helpersVisible =
      clipping.planeHelpers === null ? false : clipping.planeHelpers.visible;

    const hover = rendered.nestedGroup.highlight?.saveHover() ?? null;
    rendered.nestedGroup.highlight?.setHover(null);
    if (!clip) {
      this.renderer.localClippingEnabled = false;
      clipping.setVisible(false);
      if (clipping.planeHelpers !== null) clipping.planeHelpers.visible = false;
    }
    try {
      this.renderer.setViewport(0, 0, width, height);
      rendered.gridHelper.update(zoom);
      rendered.directLight.position.copy(camera.position);
      clipping.cull(camera, width, height, this.renderer.localClippingEnabled);
      if (studio) {
        if (this._studioManager.isEnvBackgroundActive) {
          this._studioManager.updateEnvBackground(this.renderer, camera);
        }
        this._studioManager.setCamera(camera);
        this._studioManager.render();
      } else {
        this.renderer.clear();
        this.renderer.render(rendered.scene, camera);
        if (this.renderer.localClippingEnabled && clipping.hasCaps) {
          this._drawCapOutline(camera);
        }
      }
      // Synchronous: the copy is taken before the user's view replaces the frame.
      return this.renderer.domElement.toDataURL("image/png");
    } finally {
      if (hover !== null) rendered.nestedGroup.highlight?.restoreHover(hover);
      if (studio) this._studioManager.setCamera(userCamera);
      this.renderer.localClippingEnabled = localClipping;
      clipping.setVisible(planesVisible);
      if (clipping.planeHelpers !== null) {
        clipping.planeHelpers.visible = helpersVisible;
      }
      // update() moves the light only after its render, so put it back first.
      rendered.directLight.position.copy(userCamera.position);
      this.update(this.updateMarker);
    }
  }

  /**
   * Get the current canvas as png data.
   * @param taskId - an id to identify the screenshot
   * @returns Promise resolving to task ID and data URL
   * Note: Only the canvas will be shown, no tools and orientation marker
   * @public
   */
  getImage = (taskId: string): Promise<ImageResult> => {
    if (!this.ready) {
      return Promise.resolve({ task: taskId, dataUrl: null });
    }
    // canvas.toBlob can be very slow when animation loop is off!
    this.setLoopReason("capture", true);
    this.rendered.orientationMarker.setVisible(false);
    this.update(true);

    return this.display.captureCanvas({
      taskId,
      render: () => {
        this.renderer.setViewport(
          0,
          0,
          this.state.get("cadWidth"),
          this.state.get("height"),
        );
        if (this._studioManager.isEnvBackgroundActive) {
          this._studioManager.updateEnvBackground(
            this.renderer,
            this.rendered.camera.getCamera(),
          );
        }
        if (this._studioManager.hasComposer) {
          this._studioManager.render();
        } else {
          this.renderer.render(
            this.rendered.scene,
            this.rendered.camera.getCamera(),
          );
        }
      },
      onComplete: () => {
        // Restore the loop to what the other reasons need
        this.setLoopReason("capture", false);
        this.rendered.orientationMarker.setVisible(true);
        this.update(true);
      },
    });
  };

  // ---------------------------------------------------------------------------
  // Explode Animation
  // ---------------------------------------------------------------------------

  /**
   * Calculate explode trajectories and initiate the animation.
   *
   * @param duration - duration of animation.
   * @param speed - speed of animation.
   * @param multiplier - multiplier for length of trajectories.
   * @public
   */
  explode(
    duration: number = 2,
    speed: number = 1,
    multiplier: number = 2.5,
  ): void {
    // Explode starts from the places as built, as its tracks are relative.
    this._pauseGroupPoses("explode");
    this.clearAnimation();

    const use_origin = this.getAxes0();

    const worldCenterOrOrigin = new THREE.Vector3();
    const worldObjectCenter = new THREE.Vector3();

    if (!use_origin) {
      const bb = new THREE.Box3().setFromObject(
        this.rendered.nestedGroup.rootGroup!,
      );
      bb.getCenter(worldCenterOrOrigin);
    }
    for (const id in this.rendered.nestedGroup.groups) {
      // Loop over all Group elements
      const group = this.rendered.nestedGroup.groups[id];

      const b = new THREE.Box3();
      if (group instanceof ObjectGroup) {
        b.expandByObject(group);
      }
      if (b.isEmpty()) {
        continue;
      }
      b.getCenter(worldObjectCenter);
      // Explode around global center or origin
      const worldDirection = worldObjectCenter.sub(worldCenterOrOrigin);
      const localDirection = group.parent!.worldToLocal(worldDirection.clone());

      // Use the parent to calculate the local directions
      const scaledLocalDirection = group.parent!.worldToLocal(
        worldDirection.clone().multiplyScalar(multiplier),
      );
      // and ensure to shift objects at its center and not at its position
      scaledLocalDirection.sub(localDirection);

      // build an animation track for the group with this direction
      this.addPositionTrack(
        id,
        [0, duration],
        [[0, 0, 0], scaledLocalDirection.toArray()],
      );
    }
    this.initAnimation(duration, speed, "E", false);
  }

  /**
   * Toggle explode mode on/off.
   * @param flag - whether to enable or disable explode mode
   * @param notify - whether to send notification or not.
   * @public
   */
  setExplode(flag: boolean, notify: boolean = true): void {
    const isExplodeActive = this.state.get("animationMode") === "explode";
    if (flag === isExplodeActive) return;

    if (flag) {
      // Mirror the UI button-group exclusivity: activating explode must
      // deactivate any active measurement/selection tool. activateTool()
      // already clears animationMode in the reverse direction; this makes
      // the API path symmetric with a UI click. Goes through display.setTool
      // so cadTools/picker get fully cleaned up.
      const currentTool = this.state.get("activeTool");
      if (currentTool) {
        this.display.setTool(currentTool, false);
      }
      // Explode starts from the drawn places, which the loop leaves.
      this._endMoves("explode");
      if (this.hasAnimation()) {
        this.backupAnimation();
      }
      this.explode(); // This sets animationMode to "explode" via initAnimation
    } else {
      if (this.hasAnimation()) {
        this.controlAnimation("stop");
        this.clearAnimation(); // This sets animationMode to "none"
        this.restoreAnimation();
      } else {
        this.state.set("animationMode", "none");
      }
    }

    if (!flag) this._resumeGroupPoses();

    // Send explode notification (client expects boolean, not animationMode)
    this.checkChanges({ explode: flag }, notify);
  }

  /**
   * Activate or deactivate a measurement/selection tool.
   * This is the single entry point for tool state changes - Display should call this
   * rather than mutating state directly.
   * @param name - Tool name ("distance", "properties", "select")
   * @param flag - Whether to activate (true) or deactivate (false) the tool
   */
  activateTool(name: string, flag: boolean): void {
    const currentTool = this.state.get("activeTool");

    if (flag) {
      // Activating a tool implicitly turns off explode (animationMode → "none").
      // Emit the explode=false notification so consumers don't keep a stale
      // explode=true in their reported state — otherwise the next render that
      // echoes back combined_config will set explode back on.
      const wasExplode = this.state.get("animationMode") === "explode";
      this.state.set("animationMode", "none");
      if (this.hasAnimation()) {
        this.backupAnimation();
      }
      this.state.set("activeTool", name);
      if (wasExplode) {
        this.checkChanges({ explode: false });
      }
    } else {
      // Deactivating a tool
      if (currentTool === name || name === "explode") {
        this.state.set("activeTool", null);
      }
      if (this.hasAnimation()) {
        this.controlAnimation("stop");
        this.clearAnimation();
        this.restoreAnimation();
      }
    }
    this._resumeGroupPoses();
  }

  // ---------------------------------------------------------------------------
  // Keyboard Configuration
  // ---------------------------------------------------------------------------

  /**
   * Set modifiers and action shortcuts for keymap
   *
   * @param config - keymap e.g. {"shift": "shiftKey", "ctrl": "ctrlKey", "meta": "altKey", "axes": "a", ...}
   */
  setKeyMap(config: Keymap): void {
    const modifierKeys = new Set(["shift", "ctrl", "meta", "alt"]);
    const modifiers: Partial<KeyMappingConfig> = {};
    const actions: Record<string, string> = {};

    for (const [key, value] of Object.entries(config)) {
      if (value === undefined) continue;
      if (modifierKeys.has(key)) {
        modifiers[key as keyof KeyMappingConfig] =
          value as KeyMappingConfig[keyof KeyMappingConfig];
      } else {
        actions[key] = value;
      }
    }

    if (Object.keys(modifiers).length > 0) {
      KeyMapper.set(modifiers);
      this.display.updateHelp();
    }

    if (Object.keys(actions).length > 0) {
      // Merge over the existing table: a partial config (e.g. modifiers only)
      // must not wipe the action shortcuts
      KeyMapper.setActionShortcuts({
        ...KeyMapper.getActionShortcuts(),
        ...actions,
      });
    }
    this.display.updateTooltips();
  }

  // ---------------------------------------------------------------------------
  // View Layout
  // ---------------------------------------------------------------------------

  /**
   * Get the current CAD view width.
   * @public
   */
  get cadWidth(): number {
    return this.state.get("cadWidth");
  }

  /**
   * Get the current tree width.
   * @public
   */
  get treeWidth(): number {
    return this.state.get("treeWidth");
  }

  /**
   * Get the current view height.
   * @public
   */
  get height(): number {
    return this.state.get("height");
  }

  /**
   * Get the current glass mode state.
   * @public
   */
  get glass(): boolean {
    return this.state.get("glass");
  }

  /**
   * Resize UI and renderer.
   *
   * @param cadWidth - new width of CAD View
   * @param treeWidth - new width of navigation tree
   * @param height - new height of CAD View
   * @param glass - Whether to use glass mode or not
   * @public
   */
  resizeCadView(
    cadWidth: number,
    treeWidth: number,
    height: number,
    glass: boolean = false,
  ): void {
    this.state.set("cadWidth", cadWidth);
    this.state.set("treeWidth", treeWidth);
    this.state.set("height", height);

    // Adapt renderer dimensions
    this.renderer.setSize(cadWidth, height);

    // Resize the id pick target to match the canvas
    this.idPicker?.setSize(cadWidth, height);

    // Adapt display dimensions. `glass` and `tools` are part of the sizes:
    // setSizes widens the toolbar and the body by the tree only when the tree
    // sits beside the canvas (`tools && !glass`), and updates the tree and
    // info heights only outside glass mode. Leaving them out meant neither
    // branch could ever be taken from a resize, so a non-glass viewer got a
    // toolbar and a body of `cadWidth + 2` with a `treeWidth + cadWidth` row
    // inside them - measured as a 550px toolbar over 802px of content - and a
    // tree that kept its old height. `glassMode` passes both and was right.
    this.display.setSizes({
      treeWidth: treeWidth,
      treeHeight: this.state.get("treeHeight"),
      cadWidth: cadWidth,
      height: height,
      glass: glass,
      tools: this.state.get("tools"),
    });
    // Set glass state - subscription will update UI
    this.state.set("glass", glass);

    const fullWidth = cadWidth + (glass ? 0 : treeWidth);
    this.display.updateToolbarCollapse(fullWidth);

    // Adapt camera to new dimensions
    this.rendered.camera.changeDimensions(this.bb_radius, cadWidth, height);
    this.controls.handleResize();

    // Rescale the grid labels explicitly: their size is derived from the
    // canvas height (and, for ortho, the frustum), both of which just
    // changed — but a resize alone never trips the zoom-based rescale gate
    // in Grid.update().
    this.rendered.gridHelper.resize(cadWidth, height);
    this.rendered.gridHelper.scaleLabels();
    this.rendered.gridHelper.update(this.rendered.camera.getZoom(), true);

    // Resize the post-processing composer (render targets must match viewport)
    this._studioManager.setSize(cadWidth, height);

    // update the this
    this.update(true);
  }

  // ---------------------------------------------------------------------------
  // UI Control Wrappers (delegate to display)
  // ---------------------------------------------------------------------------

  /**
   * Set camera to a predefined view direction.
   * @param direction - "iso", "front", "rear", "left", "right", "top", or "bottom"
   * @param focus - whether to focus/center on visible objects
   * @public
   */
  setView = (direction: string, focus: boolean = false): void => {
    this.display.setView(direction, focus);
  };

  /**
   * Enable/disable glass mode (transparent overlay UI).
   * @param flag - whether to enable glass mode
   * @param notify - whether to send notification or not.
   * @public
   */
  glassMode = (flag: boolean, notify: boolean = true): void => {
    this.state.set("glass", flag, notify);
    this.display.glassMode(flag);
  };

  /**
   * Collapse or expand tree nodes.
   * @param value - CollapseState enum value
   * @param notify - whether to send notification or not.
   * @public
   */
  collapseNodes = (value: CollapseState, notify: boolean = true): void => {
    this.state.set("collapse", value, notify);
    if (!this.treeview) return;
    // Translate CollapseState to treeview operations
    switch (value) {
      case CollapseState.COLLAPSED:
        this.treeview.collapseAll();
        break;
      case CollapseState.ROOT:
        this.treeview.openLevel(1);
        break;
      case CollapseState.LEAVES:
        this.treeview.openLevel(-1);
        break;
      case CollapseState.EXPANDED:
        this.treeview.expandAll();
        break;
    }
  };

  /**
   * Set the UI theme.
   * @param theme - "light", "dark", or "browser" for auto-detection
   * @returns The resolved theme ("light" or "dark")
   * @public
   */
  setTheme = (theme: ThemeInput): string => {
    return this.display.setTheme(theme);
  };

  /**
   * Show/hide the help dialog.
   * @param flag - whether to show the help dialog
   * @public
   */
  showHelp = (flag: boolean): void => {
    this.display.showHelp(flag);
  };

  /**
   * Collapse or expand the info panel in glass mode.
   * @param flag - true to show, false to collapse
   * @public
   */
  showInfoPanel = (flag: boolean): void => {
    this.display.showInfo(flag);
  };

  /**
   * @deprecated Use showInfoPanel() instead.
   */
  showInfo = (flag: boolean): void => {
    console.warn("showInfo() is deprecated, use showInfoPanel() instead.");
    this.showInfoPanel(flag);
  };

  /**
   * Collapse or expand the tools panel (tabs + content) in glass mode.
   * @param flag - true to show, false to collapse
   * @public
   */
  showToolsPanel = (flag: boolean): void => {
    this.display.showToolsPanel(flag);
  };

  /**
   * Show/hide the pinning button.
   * @param flag - whether to show the pinning button
   * @public
   */
  showPinning = (flag: boolean): void => {
    this.display.showPinning(flag);
  };

  /**
   * Show/hide the measure tools.
   * @param flag - whether to show the measure tools
   * @public
   */
  showMeasureTools = (flag: boolean): void => {
    this.display.showMeasureTools(flag);
  };

  /**
   * Show/hide the select tool.
   * @param flag - whether to show the select tool
   * @public
   */
  showSelectTool = (flag: boolean): void => {
    this.display.showSelectTool(flag);
  };

  /**
   * Show/hide the explode tool.
   * @param flag - whether to show the explode tool
   * @public
   */
  showExplodeTool = (flag: boolean): void => {
    this.display.showExplodeTool(flag);
  };

  /**
   * Show/hide the z-scale tool.
   * @param flag - whether to show the z-scale tool
   * @public
   */
  showZScaleTool = (flag: boolean): void => {
    this.display.showZScaleTool(flag);
  };

  /**
   * Get the canvas DOM element.
   * @returns The canvas element
   * @public
   */
  getCanvas = (): Element => {
    return this.display.getCanvas();
  };

  // ---------------------------------------------------------------------------
  // THREE.js Helper Factories
  // ---------------------------------------------------------------------------

  vector3(x: number = 0, y: number = 0, z: number = 0): THREE.Vector3 {
    return new THREE.Vector3(x, y, z);
  }

  quaternion(
    x: number = 0,
    y: number = 0,
    z: number = 0,
    w: number = 1,
  ): THREE.Quaternion {
    return new THREE.Quaternion(x, y, z, w);
  }
}

export { Viewer };
