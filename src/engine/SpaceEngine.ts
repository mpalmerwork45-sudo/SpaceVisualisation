import * as THREE from 'three';
import { StarRenderer, PlaneAlignment } from './StarRenderer';
import { ConstellationRenderer } from './ConstellationRenderer';
import { SolSystemRenderer } from './SolSystemRenderer';
import { DeepSpaceRenderer } from './DeepSpaceRenderer';
import { GridRenderer } from './GridRenderer';
import { MilkyWayBackground, MilkyWayMode } from './MilkyWayBackground';
import { StarFieldBackground } from './StarFieldBackground';
import { LocalDustVolume } from './LocalDustVolume';
import { GALACTIC_CENTRE_KPC, LY_PER_KPC } from './GalacticSkyModel';
import { angularDiameterToWorldSize, frameRotation, galacticFrameQuaternion, inwardViewDirection, orbitOffset, scaleDistance, viewDirectionToOrbitAngles, ViewMode } from '../utils/coordinates';
import { StarData, STARS_CATALOG } from '../data/stars';
import { DeepSpaceObjectData } from '../data/deepSpace';
import { ConstellationData, CONSTELLATIONS, outlineStars } from '../data/constellations';
import { KeplerianElements, LY_PER_AU } from '../utils/ephemeris';
import { selectableObjects } from './ObjectPicking';

interface SelectionData {
  star: StarData;
  planet: KeplerianElements;
  deepSpace: DeepSpaceObjectData;
  constellation: ConstellationData;
}

export type SelectedObjectType = keyof SelectionData;
export type ObjectSelection = {
  [Type in SelectedObjectType]: { type: Type; data: SelectionData[Type]; position: THREE.Vector3 }
}[SelectedObjectType];

export type CameraPreset =
  | 'sol_center'
  | 'galactic_center'
  | 'galactic_north' // Backward-compatible alias for the old misleading name.
  | 'look_galactic_pole'
  | 'ecliptic_north'
  | 'realistic_sky';

export type GalacticView = 'milky_way' | 'coalsack' | 'cygnus_rift';
export type NavigationMode = PlaneAlignment | 'free';

type OrbitAngles = { theta: number; phi: number };
const HALF_PI = Math.PI / 2;
const MIN_CAMERA_RADIUS = 0.0000000001;
const MAX_CAMERA_RADIUS = 2500000;
const SOL_CAMERA_RADIUS = 0.0003; // ~19 AU: close view of the planetary system.
const SKY_CAMERA_RADIUS = 0.01;
const INSPECTION_FOV = 55;
const MILLISECONDS_PER_DAY = 86_400_000;
const MIN_SIMULATION_TIME = Date.parse('0001-01-01T00:00:00Z');
const MAX_SIMULATION_TIME = Date.parse('9999-12-31T23:59:59.999Z');
const EYE_EXPOSURE = 0.82;
const ENHANCED_EXPOSURE = 1.55;

function foregroundCoverage(camera: THREE.PerspectiveCamera, position: THREE.Vector3, radius: number) {
  if (radius <= 0) return 0;
  const viewPosition = position.clone().applyMatrix4(camera.matrixWorldInverse);
  const depth = -viewPosition.z;
  if (depth <= camera.near || depth >= camera.far || viewPosition.lengthSq() <= radius ** 2) return 0;
  const halfHeight = depth * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const halfWidth = halfHeight * camera.aspect;
  // Fade the response as the apparent disc enters or leaves the viewport.
  const horizontal = 1 - THREE.MathUtils.smoothstep(Math.abs(viewPosition.x) - halfWidth, -radius, radius);
  const vertical = 1 - THREE.MathUtils.smoothstep(Math.abs(viewPosition.y) - halfHeight, -radius, radius);
  return horizontal * vertical * Math.min(1, radius ** 2 / (halfWidth * halfHeight));
}

export class SpaceEngine {
  public scene: THREE.Scene;
  public camera: THREE.PerspectiveCamera;
  public renderer: THREE.WebGLRenderer;

  public starRenderer: StarRenderer;
  public constellationRenderer: ConstellationRenderer;
  public solSystemRenderer: SolSystemRenderer;
  public deepSpaceRenderer: DeepSpaceRenderer;
  public gridRenderer: GridRenderer;
  public milkyWay: MilkyWayBackground;
  public readonly localDust: LocalDustVolume;
  public starField: StarFieldBackground;

  public viewMode: ViewMode = 'linear';
  public planeAlignment: PlaneAlignment = 'galactic';
  private freeLook = false;
  public get navigationMode(): NavigationMode { return this.freeLook ? 'free' : this.planeAlignment; }
  public observationMode: 'darkAdaptedEye' | 'enhancedOptical' = 'darkAdaptedEye';
  private eyeGain = 1;
  public spectralFilter = 'ALL';
  public focusedPlanetId: string | null = null;
  public activePreset: CameraPreset | null = 'sol_center';

  private raycaster: THREE.Raycaster;
  private mouse: THREE.Vector2;
  private container: HTMLElement;

  // Current Camera Orbit State
  public cameraTarget: THREE.Vector3 = new THREE.Vector3(0, 0, 0);
  public cameraRadius: number = SOL_CAMERA_RADIUS;
  public cameraTheta: number = Math.PI / 4;
  public cameraPhi: number = 0.4;
  public cameraRoll: number = 0;

  // Smooth Target Camera Orbit State (Gliding Flight Transitions)
  public targetCameraTarget: THREE.Vector3 = new THREE.Vector3(0, 0, 0);
  public targetCameraRadius: number = SOL_CAMERA_RADIUS;
  public targetCameraTheta: number = Math.PI / 4;
  public targetCameraPhi: number = 0.4;
  public targetCameraRoll: number = 0;
  public cameraFov: number = 55;
  public targetCameraFov: number = 55;
  // Turning in place changes the sightline independently of the orbit. Keeping
  // both angles also retains the chosen meridian when looking straight up.
  private lookAngles: OrbitAngles | null = null;
  public get lookingAway() { return !!this.lookAngles; }
  private catalogueFocus: { type: SelectedObjectType; id: string } | null = null;

  public get focusedConstellationId() {
    return !this.lookingAway && this.catalogueFocus?.type === 'constellation' ? this.catalogueFocus.id : null;
  }

  private isDragging: boolean = false;
  private suppressClick = false;
  private pointers = new Map<number, THREE.Vector2>();

  // Callbacks
  public onSelectObject?: (selection: ObjectSelection) => void;
  public onHoverObject?: (hovered: ObjectSelection | null, screenPos: { x: number; y: number }) => void;
  public onRenderFrame?: () => void;
  public onStateChange?: () => void;
  /** Fractions of the half-screen available around the centre for an outline. */
  public outlineBounds?: () => { right: number; top: number; bottom: number };

  private clock: THREE.Clock;
  private simulationTime = Date.now();
  private isSimulationPlaying = false;
  private simulatedDaysPerSecond = 7;
  private animationFrameId: number | null = null;
  private disposed = false;
  private eventController = new AbortController();

  constructor(container: HTMLElement) {
    console.log('🌌 [SpaceEngine] Initializing WebGL Engine with smooth gliding camera transitions & logarithmic depth buffer...');
    this.container = container;
    this.clock = new THREE.Clock();

    // 1. Scene setup
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x000000);
    this.scene.fog = null;

    // 2. Camera setup with high-precision logarithmic depth capability. The
    // catalogue includes objects out to ~31 Mly (M104), so the far plane must
    // not silently clip the linear-distance view.
    const aspect = (container.clientWidth || window.innerWidth) / (container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(55, aspect, 0.00000000001, 100000000);

    // 3. Renderer setup with logarithmicDepthBuffer enabled
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
      logarithmicDepthBuffer: true
    });
    // CSS keeps the hit surface covering the viewport even during rotation,
    // before the next resize event can update the WebGL drawing buffer.
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight, false);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.25;

    container.appendChild(this.renderer.domElement);

    // 4. Lighting
    const ambientLight = new THREE.AmbientLight(0xffffff, 1.4);
    this.scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.5);
    dirLight.position.set(200, 200, 200);
    this.scene.add(dirLight);

    // 5. Astronomical Milky Way Sky Dome
    this.localDust = new LocalDustVolume(this.renderer.capabilities.maxTextureSize);
    this.milkyWay = new MilkyWayBackground(this.localDust);
    this.milkyWay.setPlaneAlignment(this.planeAlignment);
    this.scene.add(this.milkyWay.mesh);

    // 6. Procedural background stars
    this.starField = new StarFieldBackground(undefined, this.localDust, this.milkyWay.armTexture);
    this.starField.setPlaneAlignment(this.planeAlignment);
    this.scene.add(this.starField.points);
    void this.loadLocalDust();

    // 7. Sub-renderers
    this.starRenderer = new StarRenderer(this.renderer.getPixelRatio());
    this.scene.add(this.starRenderer.group);

    this.constellationRenderer = new ConstellationRenderer();
    this.scene.add(this.constellationRenderer.group);

    this.solSystemRenderer = new SolSystemRenderer(this.simulationDate);
    this.scene.add(this.solSystemRenderer.group);

    this.deepSpaceRenderer = new DeepSpaceRenderer();
    this.scene.add(this.deepSpaceRenderer.group);

    this.setObservationMode('darkAdaptedEye');

    this.gridRenderer = new GridRenderer();
    this.scene.add(this.gridRenderer.group);

    // Raycasting
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();

    // Default Viewpoint: Planetary Level zoom centered on Sol
    this.rebuildAllData();
    this.setPresetViewpoint('sol_center');
    // Apply the opening pose before the first frame, without an initial glide.
    this.applyTargetCameraPose();

    // Bind event listeners
    this.bindEvents();

    // Start render loop
    this.animate();
  }

  public setNavigationMode(mode: NavigationMode) {
    if (mode === this.navigationMode) return;
    if (mode !== 'free') return this.setPlaneAlignment(mode);
    this.freeLook = true;
    this.onStateChange?.();
  }

  public adjustPitch(deltaDegrees: number) {
    this.rotateView(0, THREE.MathUtils.degToRad(deltaDegrees));
  }

  public adjustYaw(deltaDegrees: number) {
    this.rotateView(THREE.MathUtils.degToRad(deltaDegrees), 0);
  }

  /** Positive yaw looks right and positive pitch looks up. Angles in radians. */
  private rotateView(yaw: number, pitch: number, immediate = false) {
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return;
    const notify = this.activePreset !== null || (this.freeLook && !this.lookingAway);
    this.activePreset = null;
    if (this.freeLook) {
      // Local axes in Free mode can pass through either pole. Compose the
      // rotation first, then express it in the current frame for the readout.
      const rotation = this.camera.quaternion.clone()
        .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, -yaw, 0, 'YXZ')));
      const angles = new THREE.Euler().setFromQuaternion(rotation, 'YXZ');
      if (!this.lookingAway) this.holdObserver();
      this.lookAngles = { theta: HALF_PI - angles.y, phi: HALF_PI + angles.x };
      this.cameraRoll = this.targetCameraRoll = angles.z;
    } else if (this.lookAngles) {
      this.lookAngles.theta += yaw;
      this.lookAngles.phi = THREE.MathUtils.clamp(this.lookAngles.phi + pitch, 0, Math.PI);
    } else {
      // Change one coordinate at a time in the chosen horizon. A horizontal
      // drag must never change altitude, even after a frame change.
      this.targetCameraTheta = (immediate ? this.cameraTheta : this.targetCameraTheta) + yaw;
      this.targetCameraPhi = THREE.MathUtils.clamp((immediate ? this.cameraPhi : this.targetCameraPhi) + pitch, 0, Math.PI);
      if (immediate) {
        this.cameraTheta = this.targetCameraTheta;
        this.cameraPhi = this.targetCameraPhi;
      }
    }
    if (immediate || this.lookingAway) this.updateCameraPosition();
    if (notify) this.onStateChange?.();
  }

  public adjustRoll(deltaDegrees: number) {
    if (!this.freeLook || !Number.isFinite(deltaDegrees)) return;
    this.targetCameraRoll += THREE.MathUtils.degToRad(deltaDegrees);
    this.activePreset = null;
    this.onStateChange?.();
  }

  public resetOrientation() {
    this.targetCameraRoll = 0;
  }

  public returnToFocus() {
    this.lookAngles = null;
    this.activePreset = null;
    this.updateCameraPosition();
    this.onStateChange?.();
  }

  /** Observer elevation around a focus, or sightline altitude in the sky. */
  public setOrbitElevation(degrees: number) {
    if (!Number.isFinite(degrees)) return;
    this.activePreset = null;
    const elevation = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(degrees, -90, 90));
    if (this.viewMode === 'realistic' && this.lookAngles) {
      this.lookAngles.phi = HALF_PI + elevation;
      this.updateCameraPosition();
    } else {
      this.lookAngles = null;
      this.targetCameraPhi = HALF_PI + (this.viewMode === 'realistic' ? elevation : -elevation);
    }
    this.onStateChange?.();
  }

  /** Optical framing; independent of observer position and orbit radius. */
  public setFieldOfView(degrees: number) {
    if (!Number.isFinite(degrees)) return;
    this.targetCameraFov = THREE.MathUtils.clamp(degrees,0.05,90);
  }

  public turnAround180() {
    const direction = this.camera.getWorldDirection(new THREE.Vector3());
    this.turnInPlace(direction.negate());
    this.activePreset = null;
    this.onStateChange?.();
  }

  public setViewMode(mode: ViewMode) {
    if (mode === this.viewMode) return;
    const heading = this.camera.getWorldDirection(new THREE.Vector3());
    const focus = this.catalogueFocus;
    this.viewMode = mode;
    this.focusedPlanetId = null;
    this.activePreset = null;
    this.targetCameraFov = 55;
    if (mode === 'realistic') this.setObservationMode('darkAdaptedEye');
    this.rebuildAllData();

    const selection = focus && this.resolveSelection(focus.type, focus.id);
    // The angular sky is observed from Sol. The enlarged planetary meshes
    // only exist on the maps, so keep the sky heading on entry.
    if (selection?.type === 'planet' && mode === 'realistic') {
      this.aimSky(heading, 55);
    } else if (selection) this.frameObject(selection);
    else if (mode === 'realistic') this.aimSky(heading, 55);
    else {
      // A physical orbit radius (in particular, planetary zoom) has no
      // counterpart in a logarithmic map. Frame the solar neighbourhood
      // along the existing heading when no catalogue object sets the scale.
      const radius = this.inspectionDistance(scaleDistance(50, mode), 0.86);
      this.aimOrbit(new THREE.Vector3(), radius);
      this.setTargetViewDirection(heading);
    }

    // The old pose and the new catalogue use different distance scales.
    this.applyTargetCameraPose();
    this.onStateChange?.();
  }

  public setObservationMode(mode: 'darkAdaptedEye' | 'enhancedOptical') {
    const skyVisibilityChanged = mode !== this.observationMode && this.viewMode === 'realistic';
    if (mode !== this.observationMode) this.eyeGain = 1;
    this.observationMode = mode;
    this.renderer.toneMappingExposure = mode === 'enhancedOptical' ? ENHANCED_EXPOSURE : EYE_EXPOSURE * this.eyeGain;
    this.deepSpaceRenderer.setExposure(mode === 'enhancedOptical' ? 1.45 : 0.72);
    this.milkyWay.setObservationMode(mode);
    this.starField.setObservationMode(mode);
    this.starRenderer.setObservationMode(mode);
    if (skyVisibilityChanged) this.constellationRenderer.updateConstellations(this.starRenderer, this.viewMode, this.planeAlignment);
    this.onStateChange?.();
  }

  private updateEyeAdaptation(deltaSeconds: number) {
    if (this.observationMode !== 'darkAdaptedEye' || deltaSeconds <= 0) return;
    const camera = this.camera;
    camera.updateMatrixWorld();
    const position = new THREE.Vector3();
    let glare = 120 * foregroundCoverage(camera, position, this.starRenderer.visibleSunRadius);

    if (this.solSystemRenderer.group.visible) {
      const towardObserver = new THREE.Vector3();
      const towardSun = new THREE.Vector3();
      for (const { mesh } of this.solSystemRenderer.planetsMap.values()) {
        if (!mesh.visible) continue;
        mesh.getWorldPosition(position);
        const coverage = foregroundCoverage(camera, position, mesh.userData.displayRadius);
        if (coverage === 0) continue;
        towardObserver.subVectors(camera.position, position).normalize();
        towardSun.copy(position).normalize().negate();
        const litFraction = (1 + towardObserver.dot(towardSun)) * 0.5;
        const solarDistance = position.length() / LY_PER_AU;
        glare += 6 * coverage * (0.04 + 0.96 * litFraction) / Math.max(0.5, solarDistance ** 2);
      }
    }

    const targetGain = Math.max(0.20, 1 / (1 + glare));
    const responseSeconds = targetGain < this.eyeGain ? 0.35 : 3.0;
    this.eyeGain = THREE.MathUtils.damp(this.eyeGain, targetGain, 1 / responseSeconds, deltaSeconds);
    this.renderer.toneMappingExposure = EYE_EXPOSURE * this.eyeGain;
  }

  public async loadLocalDust() {
    const loaded = this.localDust.load();
    this.onStateChange?.();
    await loaded;
    if (!this.disposed) this.onStateChange?.();
  }

  public async setMilkyWayMode(mode: MilkyWayMode) {
    if (mode === 'render') void this.loadLocalDust();
    await this.milkyWay.setMode(mode);
    if (!this.disposed) this.starField.points.visible = this.milkyWay.mode === 'render';
  }

  /** Search destinations for the extended dust clouds and the entire Galactic disc. */
  public inspectGalacticView(view: GalacticView) {
    this.clearFocus();
    const external = view === 'milky_way';
    const mode = external ? 'linear' : 'realistic';
    const frameChanged = this.rotatePlaneAlignment('galactic');
    if (this.viewMode !== mode) this.setViewMode(mode);
    else if (frameChanged) this.rebuildAllData();
    this.gridRenderer.setRingsVisible(false);
    this.gridRenderer.setGridVisible(false);
    this.setObservationMode('enhancedOptical');
    this.targetCameraRoll = 0;
    this.camera.up.set(0, 1, 0);
    if (external) {
      // Fit the 38 kpc disc to the shorter viewport dimension.
      const distance = 32 * LY_PER_KPC / Math.min(1, this.camera.aspect);
      this.aimOrbit(new THREE.Vector3(GALACTIC_CENTRE_KPC * LY_PER_KPC, 0, 0), distance);
      this.targetCameraFov = 62;
      this.setTargetViewDirection(new THREE.Vector3(0, -1, 0));
    } else {
      const l = THREE.MathUtils.degToRad(view === 'coalsack' ? 302 : 78);
      const b = THREE.MathUtils.degToRad(view === 'coalsack' ? -2 : 2);
      this.aimSky(new THREE.Vector3(Math.cos(l)*Math.cos(b), Math.sin(b), -Math.sin(l)*Math.cos(b)), 16);
    }
    this.applyTargetCameraPose();
    this.onStateChange?.();
  }

  public setPlaneAlignment(alignment: PlaneAlignment) {
    if (this.navigationMode === alignment) return;
    if (this.rotatePlaneAlignment(alignment)) this.rebuildAllData();
    this.updateCameraPosition();
    this.onStateChange?.();
  }

  private rotatePlaneAlignment(alignment: PlaneAlignment) {
    // Re-level even when leaving Free for its original reference frame.
    this.freeLook = false;
    this.camera.up.set(0, 1, 0);
    this.cameraRoll = this.targetCameraRoll = 0;
    if (alignment === this.planeAlignment) return false;
    const rotation = frameRotation(this.planeAlignment, alignment);
    this.cameraTarget.applyQuaternion(rotation);
    this.targetCameraTarget.applyQuaternion(rotation);
    const rotateAngles = (theta: number, phi: number) =>
      viewDirectionToOrbitAngles(inwardViewDirection(theta, phi).applyQuaternion(rotation));
    const current = rotateAngles(this.cameraTheta, this.cameraPhi);
    const target = rotateAngles(this.targetCameraTheta, this.targetCameraPhi);
    this.cameraTheta = current.theta;
    this.cameraPhi = current.phi;
    this.targetCameraTheta = target.theta;
    this.targetCameraPhi = target.phi;
    if (this.lookAngles) this.lookAngles = rotateAngles(this.lookAngles.theta, this.lookAngles.phi);
    this.planeAlignment = alignment;
    this.activePreset = null;
    this.milkyWay.setPlaneAlignment(alignment);
    this.starField.setPlaneAlignment(alignment);
    return true;
  }

  public setSpectralFilter(filter: string) {
    if (filter === this.spectralFilter) return;
    this.spectralFilter = filter;
    this.starRenderer.updateStars(this.viewMode, this.planeAlignment, filter);
    this.constellationRenderer.updateConstellations(this.starRenderer, this.viewMode, this.planeAlignment);
    this.onStateChange?.();
  }

  public get simulationDate() { return new Date(this.simulationTime); }
  public get simulationPlaying() { return this.isSimulationPlaying; }
  public get simulationSpeed() { return this.simulatedDaysPerSecond; }

  public setSimulationDate(date: Date) {
    const time = date.getTime();
    if (!Number.isFinite(time)) return;
    this.updateSimulationTime(THREE.MathUtils.clamp(time, MIN_SIMULATION_TIME, MAX_SIMULATION_TIME));
    this.updateCameraPosition();
    this.onStateChange?.();
  }

  public setSimulationPlaying(playing: boolean) {
    this.isSimulationPlaying = playing && this.simulationTime < MAX_SIMULATION_TIME;
    this.onStateChange?.();
  }

  public setSimulationSpeed(daysPerSecond: number) {
    if (!Number.isFinite(daysPerSecond) || daysPerSecond <= 0) return;
    this.simulatedDaysPerSecond = daysPerSecond;
    this.onStateChange?.();
  }

  private advanceSimulation(seconds: number) {
    if (!this.simulationPlaying || seconds <= 0) return;
    const time = Math.min(MAX_SIMULATION_TIME, this.simulationTime + seconds * this.simulationSpeed * MILLISECONDS_PER_DAY);
    this.updateSimulationTime(time);
    if (time === MAX_SIMULATION_TIME) this.setSimulationPlaying(false);
  }

  private updateSimulationTime(time: number) {
    if (time === this.simulationTime) return;
    const planet = this.focusedPlanetId ? this.solSystemRenderer.planetsMap.get(this.focusedPlanetId) : undefined;
    const previous = planet?.mesh.getWorldPosition(new THREE.Vector3());
    this.simulationTime = time;
    this.solSystemRenderer.updateDate(this.simulationDate);
    if (planet && previous) {
      const shift = planet.mesh.getWorldPosition(new THREE.Vector3()).sub(previous);
      this.cameraTarget.add(shift);
      this.targetCameraTarget.add(shift);
    }
  }

  /** Resolve by identity at action time; never reuse coordinates from an old view. */
  public resolveSelection(type: SelectedObjectType, id: string): ObjectSelection | null {
    if (type === 'star') {
      const data = STARS_CATALOG.find(star => star.id === id);
      return data ? { type, data, position: this.starRenderer.calculateStarPosition(data, this.viewMode, this.planeAlignment) } : null;
    }
    if (type === 'planet') {
      const node = this.solSystemRenderer.planetsMap.get(id);
      return node ? { type, data: node.data, position: node.mesh.getWorldPosition(new THREE.Vector3()) } : null;
    }
    if (type === 'deepSpace') {
      const node = this.deepSpaceRenderer.objectsMap.get(id);
      return node ? { type, data: node.data, position: node.position.clone() } : null;
    }
    if (type === 'constellation') {
      const data = CONSTELLATIONS.find(item => item.id === id);
      if (!data) return null;
      const positions = this.constellationPositions(data);
      const position = positions.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(positions.length || 1);
      return { type, data, position };
    }
    return null;
  }

  private constellationPositions(data: ConstellationData) {
    return outlineStars(data).map(star => this.starRenderer.calculateStarPosition(star, this.viewMode, this.planeAlignment));
  }

  public rebuildAllData() {
    this.starRenderer.updateStars(this.viewMode, this.planeAlignment, this.spectralFilter);
    this.solSystemRenderer.setPlaneAlignment(this.planeAlignment);
    this.constellationRenderer.updateConstellations(this.starRenderer, this.viewMode, this.planeAlignment);
    this.deepSpaceRenderer.updateDeepSpace(this.viewMode, this.planeAlignment);
    this.gridRenderer.updateGrid(this.viewMode, this.planeAlignment);
  }

  public setPresetViewpoint(preset: CameraPreset) {
    if (preset === 'galactic_center' || preset === 'galactic_north') {
      const centreDistance = scaleDistance(GALACTIC_CENTRE_KPC * LY_PER_KPC, this.viewMode);
      const direction = new THREE.Vector3(centreDistance, 0, 0)
        .applyQuaternion(galacticFrameQuaternion(this.planeAlignment))
        .sub(this.camera.position);
      if (direction.lengthSq() < 1e-20) return;
      this.turnInPlace(direction);
      this.activePreset = 'galactic_center';
      this.onStateChange?.();
      return;
    }
    if (preset === 'realistic_sky') {
      this.setViewMode('realistic');
      if (this.observationMode !== 'darkAdaptedEye') this.setObservationMode('darkAdaptedEye');
      this.activePreset = preset;
      this.onStateChange?.();
      return;
    }
    this.clearFocus();
    this.targetCameraRoll = 0;
    this.targetCameraFov = 55;

    const solView = preset === 'sol_center';
    const frameChanged = !solView && this.rotatePlaneAlignment(preset === 'look_galactic_pole' ? 'galactic' : 'ecliptic');
    const modeChanged = this.viewMode !== 'linear';
    this.viewMode = 'linear';
    this.gridRenderer.setRingsVisible(!solView);
    this.gridRenderer.setGridVisible(!solView);
    if (frameChanged || modeChanged) this.rebuildAllData();
    this.targetCameraTarget.set(0, 0, 0);
    this.targetCameraRadius = solView ? SOL_CAMERA_RADIUS : 85;
    if (solView) {
      // Face the Galactic centre through Sol in the user's chosen frame.
      this.setTargetViewDirection(
        new THREE.Vector3(1, 0, 0).applyQuaternion(galacticFrameQuaternion(this.planeAlignment))
      );
    } else {
      this.setTargetViewDirection(new THREE.Vector3(0, -1, 0));
    }
    this.camera.up.set(0, 1, 0);
    this.activePreset = preset;
    this.onStateChange?.();
  }

  public flyToPosition(targetPos: THREE.Vector3, focusRadius: number = 15) {
    this.clearFocus();
    this.aimOrbit(targetPos, focusRadius);
    this.onStateChange?.();
  }

  private aimOrbit(targetPos: THREE.Vector3, focusRadius: number) {
    this.lookAngles = null;
    this.targetCameraTarget.copy(targetPos);
    this.targetCameraRadius = THREE.MathUtils.clamp(focusRadius, MIN_CAMERA_RADIUS, MAX_CAMERA_RADIUS);
    this.targetCameraFov = INSPECTION_FOV;
  }

  /** Fit the silhouette of a bounding sphere into the shorter viewport dimension. */
  private inspectionDistance(radius: number, fraction: number) {
    const halfHeight = Math.tan(THREE.MathUtils.degToRad(INSPECTION_FOV / 2));
    const halfAngle = Math.atan(halfHeight * Math.min(1, this.camera.aspect) * fraction);
    return radius / Math.sin(halfAngle);
  }

  public focusPlanet(id: string) {
    if (!this.solSystemRenderer.planetsMap.has(id)) return;
    this.clearFocus();
    if (this.viewMode !== 'linear') this.setViewMode('linear');
    const selection = this.resolveSelection('planet', id);
    if (selection) this.frameObject(selection);
    this.onStateChange?.();
  }

  public focusObject(type: SelectedObjectType, id: string) {
    if (type === 'planet') return this.focusPlanet(id);
    if (type === 'star' && id === 'sol') return this.setPresetViewpoint('sol_center');
    const selection = this.resolveSelection(type, id);
    if (!selection) return;
    this.frameObject(selection);
    this.onStateChange?.();
  }

  private frameObject(selection: ObjectSelection) {
    const { type, data, position } = selection;
    this.catalogueFocus = { type, id: data.id };
    this.focusedPlanetId = null;
    this.activePreset = null;

    if (type === 'constellation') {
      this.frameConstellation(data, position);
      return;
    }
    const angularSize = type === 'deepSpace' ? data.galaxy?.majorArcmin ?? data.angularSizeArcmin : 0;
    if (this.viewMode === 'realistic') {
      const fov = type === 'deepSpace' ? this.skyObjectFov(angularSize) : 12;
      this.aimSky(position, fov);
      return;
    }
    if (type === 'planet') {
      const planet = this.solSystemRenderer.planetsMap.get(data.id)!;
      // Ring geometry is expressed in equatorial planet radii.
      const outerRadius = planet.rings?.geometry.parameters.outerRadius ?? 1;
      this.aimOrbit(position, this.inspectionDistance(planet.mesh.userData.displayRadius * outerRadius, 0.53));
      // An oblique phase reveals relief at the terminator. For Saturn, select
      // the illuminated side of the ring plane so the gaps and shadows read.
      const radial = position.clone().normalize();
      const pole = new THREE.Vector3(0, 1, 0);
      if (planet.rings) pole.applyQuaternion(planet.mesh.quaternion);
      pole.applyQuaternion(this.solSystemRenderer.group.quaternion);
      if (planet.rings && pole.dot(radial) > 0) pole.negate();
      const across = new THREE.Vector3().crossVectors(pole, radial).normalize();
      const above = new THREE.Vector3().crossVectors(radial, across);
      this.setTargetViewDirection(radial.addScaledVector(across, 0.9).addScaledVector(above, -0.8));
      this.targetCameraRoll = 0;
      this.camera.up.set(0, 1, 0);
      this.focusedPlanetId = data.id;
      return;
    }

    if (type === 'deepSpace') {
      const diameter = this.viewMode === 'linear' && data.galaxy
        ? data.galaxy.physicalDiameterLy : angularDiameterToWorldSize(angularSize, position.length());
      this.aimOrbit(position, this.inspectionDistance(diameter / 2, 0.78));
      this.setTargetViewDirection(position);
      return;
    }
    this.aimOrbit(position, Math.max(10, position.length() * 0.5));
  }

  /** Face the outline from Sol's side. In a physical map its stars span
   * different depths, so fit each endpoint to the perspective frustum. */
  private frameConstellation(data: ConstellationData, centre: THREE.Vector3) {
    const sky = this.viewMode === 'realistic';
    const { theta, phi } = viewDirectionToOrbitAngles(centre);
    const view = new THREE.Quaternion().setFromEuler(
      new THREE.Euler(phi - HALF_PI, HALF_PI - theta, this.targetCameraRoll, 'YXZ')
    ).invert();
    const slope = Math.tan(THREE.MathUtils.degToRad(INSPECTION_FOV / 2));
    const bounds = this.outlineBounds?.() ?? { right: 0.75, top: 0.75, bottom: 0.75 };
    let required = 0;
    for (const point of this.constellationPositions(data)) {
      if (!sky) point.sub(centre);
      point.applyQuaternion(view);
      const halfWidth = this.camera.aspect * (point.x < 0 ? 0.75 : bounds.right);
      const halfHeight = point.y > 0 ? bounds.top : bounds.bottom;
      const extent = Math.max(Math.abs(point.x) / halfWidth, Math.abs(point.y) / halfHeight);
      required = Math.max(required, sky ? extent / -point.z : point.z + extent / slope);
    }
    if (sky) {
      this.aimSky(centre, 2 * THREE.MathUtils.radToDeg(Math.atan(required)));
    } else {
      this.aimOrbit(centre, required);
      this.setTargetViewDirection(centre);
    }
  }

  private clearFocus() {
    this.lookAngles = null;
    this.catalogueFocus = null;
    this.focusedPlanetId = null;
    this.activePreset = null;
  }

  /** Face a sky direction while keeping the observer at Sol. */
  public focusSkyDirection(targetPos: THREE.Vector3, fieldOfViewDeg: number = 12) {
    if (targetPos.lengthSq() === 0) return;
    this.clearFocus();
    this.aimSky(targetPos, fieldOfViewDeg);
    this.onStateChange?.();
  }

  private aimSky(direction: THREE.Vector3, fieldOfViewDeg: number) {
    this.lookAngles = null;
    this.targetCameraTarget.set(0, 0, 0);
    this.targetCameraRadius = SKY_CAMERA_RADIUS;
    this.setTargetViewDirection(direction);
    this.targetCameraFov = THREE.MathUtils.clamp(fieldOfViewDeg, 0.05, 90);
  }

  /** Focus an extended catalogue object at a useful multiple of its angular size. */
  public focusSkyObject(targetPos: THREE.Vector3, angularSizeArcmin: number = 60) {
    this.focusSkyDirection(targetPos, this.skyObjectFov(angularSizeArcmin));
  }

  private skyObjectFov(angularSizeArcmin: number) {
    const halfAngle = THREE.MathUtils.degToRad(angularSizeArcmin / 120);
    const tanHalfFov = Math.tan(halfAngle) / (0.72 * Math.min(1, this.camera.aspect));
    return 2 * THREE.MathUtils.radToDeg(Math.atan(tanHalfFov));
  }

  private applyTargetCameraPose() {
    this.cameraTarget.copy(this.targetCameraTarget);
    this.cameraRadius = this.targetCameraRadius;
    this.cameraTheta = this.targetCameraTheta;
    this.cameraPhi = this.targetCameraPhi;
    this.cameraRoll = this.targetCameraRoll;
    this.cameraFov = this.targetCameraFov;
    this.updateCameraPosition();
  }

  private holdObserver() {
    this.targetCameraTarget.copy(this.cameraTarget);
    this.targetCameraRadius = this.cameraRadius;
    this.targetCameraTheta = this.cameraTheta;
    this.targetCameraPhi = this.cameraPhi;
    this.targetCameraFov = this.cameraFov;
    this.targetCameraRoll = this.cameraRoll;
  }

  private turnInPlace(direction: THREE.Vector3) {
    this.holdObserver();
    this.lookAngles = viewDirectionToOrbitAngles(direction);
    this.updateCameraPosition();
  }

  public updateCameraPosition() {
    this.cameraPhi = THREE.MathUtils.clamp(this.cameraPhi, 0, Math.PI);
    this.cameraRadius = THREE.MathUtils.clamp(this.cameraRadius, MIN_CAMERA_RADIUS, MAX_CAMERA_RADIUS);

    if (this.viewMode === 'realistic') {
      this.camera.position.set(0, 0, 0);
    } else {
      this.camera.position.copy(this.cameraTarget).add(orbitOffset(this.cameraRadius, this.cameraTheta, this.cameraPhi));
    }

    // Construct the frame directly. lookAt loses the meridian at the poles
    // and can lose precision when a tiny orbit is far from the world origin.
    const theta = this.lookAngles?.theta ?? this.cameraTheta;
    const phi = this.lookAngles?.phi ?? this.cameraPhi;
    this.camera.rotation.set(phi - HALF_PI, HALF_PI - theta, this.cameraRoll, 'YXZ');

    if (this.camera.fov !== this.cameraFov) {
      this.camera.fov = this.cameraFov;
      this.camera.updateProjectionMatrix();
    }

    this.solSystemRenderer.group.visible = this.viewMode !== 'realistic' && this.camera.position.lengthSq() < 0.005 ** 2;
  }

  private setTargetViewDirection(direction: THREE.Vector3) {
    const { theta, phi } = viewDirectionToOrbitAngles(direction);
    this.targetCameraTheta = theta;
    this.targetCameraPhi = phi;
  }

  private zoomBy(factor: number, immediate = false) {
    if (this.viewMode === 'realistic') {
      this.setFieldOfView(this.targetCameraFov * factor);
      if (immediate) this.cameraFov = this.targetCameraFov;
      return;
    }
    this.targetCameraRadius = THREE.MathUtils.clamp(this.targetCameraRadius * factor, MIN_CAMERA_RADIUS, MAX_CAMERA_RADIUS);
    if (immediate) this.cameraRadius = this.targetCameraRadius;
  }

  /** Release GPU resources when the visualizer is unmounted or replaced. */
  public dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.animationFrameId !== null) cancelAnimationFrame(this.animationFrameId);
    this.eventController.abort();

    this.deepSpaceRenderer.dispose();
    this.starField.dispose();
    this.milkyWay.dispose();
    this.localDust.dispose();
    this.solSystemRenderer.dispose();
    this.scene.remove(this.deepSpaceRenderer.group, this.starField.points, this.milkyWay.mesh, this.solSystemRenderer.group);
    this.scene.traverse(object => {
      if (object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Line) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach(item => item.dispose());
        else material.dispose();
      }
    });
    this.renderer.dispose();
    if (this.renderer.domElement.parentElement === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }

  private bindEvents() {
    const signal = this.eventController.signal;
    window.addEventListener('resize', this.onWindowResize, { signal });

    const dom = this.renderer.domElement;
    dom.addEventListener('webglcontextlost', event => event.preventDefault(), { signal });
    dom.addEventListener('webglcontextrestored', () => this.milkyWay.invalidate(), { signal });

    // Labels sit above the canvas and must support the same gestures. Capture
    // on the label itself so ordinary clicks still reach its inspect action.
    const scene = this.container.parentElement ?? this.container;
    const surface = (event: Event) => {
      if (event.target === dom) return dom;
      return event.target instanceof Element ? event.target.closest<HTMLElement>('#labels-container > *') : null;
    };
    scene.addEventListener('contextmenu', event => {
      if (surface(event)) event.preventDefault();
    }, { signal });
    scene.addEventListener('pointerdown', event => {
      const target = surface(event);
      if (!target || (event.button !== 0 && event.button !== 2)) return;
      target.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, new THREE.Vector2(event.clientX, event.clientY));
      this.isDragging = true;
      this.suppressClick = this.pointers.size > 1 || event.button === 2;
      this.clearHover();
    }, { signal });

    scene.addEventListener('pointermove', event => {
      const { clientX: x, clientY: y, pointerId } = event;
      const previous = this.pointers.get(pointerId);
      if (!previous) {
        if (!this.isDragging && event.target === dom && event.pointerType !== 'touch') {
          this.updatePointer(x, y);
          this.checkHover(x, y);
        }
        return;
      }
      if (this.pointers.size === 2) {
        const other = [...this.pointers.entries()].find(([id]) => id !== pointerId)![1];
        const oldDistance = previous.distanceTo(other);
        previous.set(x, y);
        const newDistance = previous.distanceTo(other);
        if (newDistance > 0 && oldDistance > 0) this.zoomBy(oldDistance / newDistance, true);
        return;
      }
      const dx = x - previous.x, dy = y - previous.y;
      if (!this.suppressClick && Math.hypot(dx, dy) <= 4) return;
      this.suppressClick = true;
      previous.set(x, y);
      if (this.pointers.size !== 1) return;
      // Match the angular size of a pixel at the centre of the view, including
      // through a narrow field of view. Dragging pulls the sky with the pointer.
      const radians = 2 * Math.tan(THREE.MathUtils.degToRad(this.cameraFov / 2)) / Math.max(1, dom.clientHeight);
      this.rotateView(-dx * radians, dy * radians, true);
    }, { signal });

    const releasePointer = (event: PointerEvent) => {
      if (!this.pointers.delete(event.pointerId)) return;
      this.isDragging = this.pointers.size > 0;
    };
    scene.addEventListener('pointerup', releasePointer, { signal });
    scene.addEventListener('pointercancel', releasePointer, { signal });
    scene.addEventListener('lostpointercapture', releasePointer, { signal });
    dom.addEventListener('pointerleave', () => this.clearHover(), { signal });

    scene.addEventListener('wheel', event => {
      if (!surface(event) || event.deltaY === 0) return;
      event.preventDefault();
      this.clearHover();
      this.zoomBy(event.deltaY > 0 ? 1.15 : 0.85);
    }, { passive: false, signal });

    scene.addEventListener('click', event => {
      if (!surface(event)) return;
      if (this.suppressClick && event.detail > 0) {
        event.preventDefault();
        event.stopPropagation();
        this.suppressClick = false;
        return;
      }
      if (event.target !== dom) return;
      this.updatePointer(event.clientX, event.clientY);
      this.checkClick();
    }, { capture: true, signal });
  }

  private clearHover() {
    this.onHoverObject?.(null, { x: 0, y: 0 });
    this.renderer.domElement.style.cursor = 'grab';
  }

  private updatePointer(x: number, y: number) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.mouse.set((x - rect.left) / rect.width * 2 - 1, -(y - rect.top) / rect.height * 2 + 1);
  }

  private pickObject(): ObjectSelection | null {
    this.scene.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    this.raycaster.setFromCamera(this.mouse, this.camera);
    const canvas = this.renderer.domElement;
    const star = this.starRenderer.pickStar(this.camera, this.mouse, canvas.clientWidth, canvas.clientHeight);
    // A fixed pixel hit tolerance; the default 1-world-unit line threshold
    // swallowed the entire AU-scale Solar System.
    const objects = selectableObjects([this.starRenderer.group, this.solSystemRenderer.group, this.deepSpaceRenderer.group, this.constellationRenderer.group]);
    const hits = this.raycaster.intersectObjects(objects.filter(object => !(object instanceof THREE.LineSegments)), false);
    const angularTolerance = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov/2)) * 4 / (this.renderer.domElement.clientHeight || 1000);
    objects.forEach(object => {
      if (!(object instanceof THREE.LineSegments)) return;
      if (!object.geometry.boundingSphere) object.geometry.computeBoundingSphere();
      const centre = object.localToWorld(object.geometry.boundingSphere!.center.clone());
      this.raycaster.params.Line!.threshold = Math.max(this.camera.near, this.camera.position.distanceTo(centre)) * angularTolerance;
      this.raycaster.intersectObject(object, false, hits);
    });
    hits.sort((a, b) => a.distance - b.distance);
    for (const hit of hits) {
      if (star && star.distance < hit.distance) return this.resolveSelection('star', star.id);
      const info = hit.object.userData;
      const data = info.starData || info.planetData || info.deepObjectData || info.constellationData;
      if (data) return this.resolveSelection(info.type, data.id);
    }
    return star ? this.resolveSelection('star', star.id) : null;
  }

  private checkHover(screenX: number, screenY: number) {
    if (!this.onHoverObject) return;

    const selection = this.pickObject();
    if (selection) {
      this.onHoverObject(selection, { x: screenX, y: screenY });
      this.renderer.domElement.style.cursor = 'pointer';
      return;
    }

    this.onHoverObject(null, { x: 0, y: 0 });
    this.renderer.domElement.style.cursor = 'grab';
  }

  private checkClick() {
    const selection = this.pickObject();
    if (selection) this.onSelectObject?.(selection);
  }

  private onWindowResize = () => {
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const ratio = Math.min(window.devicePixelRatio, 2);
    if (this.renderer.getPixelRatio() !== ratio) {
      this.renderer.setPixelRatio(ratio);
      this.starRenderer.setPixelRatio(ratio);
    }
    this.renderer.setSize(width, height, false);
  };

  /** Damp the remaining travel relative to the destination's scale. An
   * approach from Mpc to AU must cover each order of magnitude promptly,
   * without letting the camera overshoot the object or drift indefinitely. */
  private advanceCamera(seconds: number) {
    if (!(seconds > 0)) return;
    const remaining = Math.exp(-8 * seconds);
    const radius = this.targetCameraRadius;
    const gap = Math.max(Math.abs(this.cameraRadius - radius), this.cameraTarget.distanceTo(this.targetCameraTarget));
    if (gap > 0) {
      const relative = gap / radius;
      const next = Math.expm1(Math.log1p(relative) * remaining);
      if (next < 1e-6) {
        this.cameraRadius = radius;
        this.cameraTarget.copy(this.targetCameraTarget);
      } else {
        // Keep the same interpolation fraction for position and orbit radius.
        // Compute from the destination to retain precision on very long
        // flights when only a tiny fraction remains.
        const fraction = next / relative;
        this.cameraTarget.sub(this.targetCameraTarget).multiplyScalar(fraction).add(this.targetCameraTarget);
        this.cameraRadius = radius + (this.cameraRadius - radius) * fraction;
      }
    }
    // Scale the settling tolerance with the angular zoom. Snap to exact
    // target values once subpixel errors can no longer affect the view.
    const tolerance = THREE.MathUtils.degToRad(this.targetCameraFov) * 1e-5;
    const dampAngle = (current: number, target: number) => {
      const diff = current - target;
      const shortest = Math.atan2(Math.sin(diff), Math.cos(diff)) * remaining;
      return Math.abs(shortest) < tolerance ? target : target + shortest;
    };
    this.cameraTheta = dampAngle(this.cameraTheta, this.targetCameraTheta);
    this.cameraRoll = dampAngle(this.cameraRoll, this.targetCameraRoll);
    const phiError = (this.cameraPhi - this.targetCameraPhi) * remaining;
    this.cameraPhi = this.targetCameraPhi + (Math.abs(phiError) < tolerance ? 0 : phiError);
    const fovError = Math.log(this.cameraFov / this.targetCameraFov) * remaining;
    this.cameraFov = this.targetCameraFov * (Math.abs(fovError) < 1e-5 ? 1 : Math.exp(fovError));
  }

  private animate = () => {
    if (this.disposed) return;
    this.animationFrameId = requestAnimationFrame(this.animate);
    const deltaSeconds = this.clock.getDelta();
    if (this.renderer.getContext().isContextLost()) return;

    const elapsedTime = this.clock.elapsedTime;
    this.advanceSimulation(deltaSeconds);

    if (!this.isDragging) this.advanceCamera(deltaSeconds);
    this.updateCameraPosition();

    this.milkyWay.mesh.position.copy(this.camera.position);
    if (this.starField.points.visible) this.starField.update(this.camera, this.viewMode);
    this.milkyWay.update(this.renderer, this.camera, this.viewMode, this.isDragging ? 0 : deltaSeconds);

    this.starRenderer.animate(this.camera);
    this.updateEyeAdaptation(deltaSeconds);
    this.constellationRenderer.animate(elapsedTime, this.focusedConstellationId);
    this.solSystemRenderer.animate(elapsedTime);
    this.deepSpaceRenderer.animate(elapsedTime, this.camera, this.viewMode);

    if (this.onRenderFrame) {
      this.onRenderFrame();
    }

    this.renderer.render(this.scene, this.camera);
  };
}
