import { SpaceEngine, GalacticView, NavigationMode, ObjectSelection, SelectedObjectType } from '../engine/SpaceEngine';
import { PLANET_EPHEMERIS, LY_PER_AU } from '../utils/ephemeris';
import { getSpectralCssColor } from '../utils/coordinates';
import { AudioEngine } from './AudioEngine';
import { LabelOverlay } from './LabelOverlay';
import { projectHorizon } from './planeGuides';
import { outlineStars } from '../data/constellations';
import { PLANET_APPEARANCE } from '../data/planetAppearance';
import { Vector3 } from 'three';
import { matchesSpectralFilter } from '../engine/StarRenderer';
import { DEEP_SPACE_LABELS, planetKind, searchCatalogue } from './catalogueSearch';

function planetDistance(position: Vector3) {
  return `${(position.length() / LY_PER_AU).toFixed(2)} AU`;
}

function stat(label: string, value: string | number) {
  return `<div class="stat-box"><span class="stat-label">${label}</span><span class="stat-value">${value}</span></div>`;
}

export class UIManager {
  private engine: SpaceEngine;
  private audioEngine: AudioEngine;
  private uiContainer: HTMLElement;
  private labelOverlay: LabelOverlay;
  private guideLayer!: SVGSVGElement;
  private lastLayers?: string;

  private tooltipElem!: HTMLElement;
  private modalElem!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private searchResultsElem!: HTMLElement;

  constructor(engine: SpaceEngine, uiContainer: HTMLElement) {
    console.log('🎨 [UIManager] Constructor called.');
    this.engine = engine;
    this.uiContainer = uiContainer;
    this.audioEngine = new AudioEngine();

    this.createUIOverlay();

    const labelsContainer = document.getElementById('labels-container')!;
    this.labelOverlay = new LabelOverlay(engine, labelsContainer, (type, id) => this.selectAndFocus(type, id));

    this.bindEngineCallbacks();
    this.engine.onStateChange = () => this.syncEngineControls();
    this.engine.outlineBounds = () => this.outlineBounds();
    this.syncEngineControls();

    this.engine.onRenderFrame = () => {
      this.syncPlanetControls();
      this.updateOrientationTelemetry();
      if (this.guideLayer.style.display !== 'none') this.updatePlaneGuides();
      if (this.engine.simulationPlaying) this.updateSimulationReadout();
      this.labelOverlay.updateLabels();
    };
  }

  private createUIOverlay() {
    this.uiContainer.innerHTML = `
      <svg id="plane-guides" style="display:none" aria-hidden="true" width="100%" height="100%">
        <g data-plane="galactic"><path/><text>Galactic plane</text></g>
        <g data-plane="ecliptic"><path/><text>Ecliptic</text></g>
      </svg>
      <!-- MAIN TOP NAVIGATION BAR -->
      <div class="top-controls">
      <header class="navbar">
        <div class="brand">
          <div class="logo-icon">✨</div>
          <div class="brand-text">
            <h1>SOL & NEARBY UNIVERSE</h1>
            <span class="subtext" id="map-readout">Linear map</span>
          </div>
        </div>

        <div class="navigation-modes" role="group" aria-label="Camera navigation">
          <button data-navigation="galactic" title="Keep the Milky Way plane level. Zero azimuth points along the Galactic centre direction.">Galactic</button>
          <button data-navigation="ecliptic" title="Keep the Solar System plane level. Zero azimuth points toward the March equinox.">Ecliptic</button>
          <button data-navigation="free" title="Turn in place on local axes. Use Q and E to roll.">Free</button>
        </div>
        <details class="navigation-options" id="navigation-options" name="camera-panel">
        <summary>Explore & settings</summary>
        <div class="nav-controls">
          <!-- VIEW MODE SELECTOR -->
          <div class="control-group">
            <span class="group-label">Sky View Mode:</span>
            <button id="btn-mode-easy" class="btn-mode active" title="Physical distances from Sol with enlarged markers for stars and planets">
              ✨ Easy-to-Read 3D
            </button>
            <button id="btn-mode-log" class="btn-mode" title="Logarithmic distance compression showing local stars, nebulae and Andromeda on one map">
              🌀 Logarithmic
            </button>
            <button id="btn-mode-real" class="btn-mode" title="Sol-centred angular sky with dim, nearly colourless eye exposure; a display approximation, not a long-exposure photograph">
              🔭 Realistic Sky
            </button>
          </div>

          <!-- QUICK ORIENTATION CONTROLS -->
          <div class="control-group">
            <span class="group-label">Preset Viewpoints:</span>
            <button id="btn-view-galaxy" class="btn-preset" title="See the whole Milky Way from above its north pole">
              Whole Milky Way
            </button>
            <button id="btn-center-galactic-center" class="btn-preset" title="Turn toward the Galactic centre from here, preserving your position, focus and zoom">
              🧭 Center Galactic Bulge
            </button>
            <button id="btn-turn-180" class="btn-preset" title="Flips the current heading by 180°; from the bulge this faces the Galactic anticentre at l=180°, b=0°">
              🔄 Turn 180°
            </button>
            <button id="btn-top-g-pole" class="btn-preset" title="Top-down view looking from North Galactic Pole down at Sol and Galactic Plane">
              🌌 Top View (Galactic Pole)
            </button>
            <button id="btn-top-e-pole" class="btn-preset" title="Look down at Sol from above the Solar System plane">
              Top view (Ecliptic)
            </button>
            <button id="btn-view-sol" class="btn-preset active" title="Close Solar System view centred on Sol, facing the Galactic centre">
              ☀️ Sol Planetary Zoom
            </button>
          </div>

          <div class="control-group simulation-controls">
            <label class="group-label" for="simulation-date">Orbit date (UTC)</label>
            <input type="date" id="simulation-date" min="0001-01-01" max="9999-12-31" />
            <button id="simulation-play" class="btn-icon" type="button">Play</button>
            <label class="simulation-rate" for="simulation-speed">Days/sec</label>
            <select id="simulation-speed">
              <option value="1">1</option><option value="7">7</option>
              <option value="30">30</option><option value="365">365</option>
            </select>
            <button id="simulation-today" class="btn-icon" type="button">Today</button>
          </div>

          <!-- TOGGLES -->
          <div class="control-group toggles-group">
            <label class="toggle-switch" title="Label stars and Galactic landmarks at the current scale">
              <input type="checkbox" id="chk-star-labels" checked>
              <span class="slider"></span>
              <span class="toggle-label">Stars &amp; landmarks</span>
            </label>

            <label class="toggle-switch">
              <input type="checkbox" id="chk-planet-labels" checked>
              <span class="slider"></span>
              <span class="toggle-label">Planet labels</span>
            </label>

            <label class="toggle-switch" title="Show lines between visible stars and label their constellations">
              <input type="checkbox" id="chk-constellations">
              <span class="slider"></span>
              <span class="toggle-label">Constellations</span>
            </label>

            <label class="toggle-switch" title="Toggle Planetary Orbit Paths (Default OFF)">
              <input type="checkbox" id="chk-planet-orbits">
              <span class="slider"></span>
              <span class="toggle-label">Planetary Orbits</span>
            </label>

            <label class="toggle-switch" title="Show a reference grid through Sol in the selected plane">
              <input type="checkbox" id="chk-grid">
              <span class="slider"></span>
              <span class="toggle-label">Map grid</span>
            </label>
            <label class="toggle-switch" title="Rings at 10, 25, 50 and 100 light-years from Sol">
              <input type="checkbox" id="chk-rings">
              <span class="slider"></span>
              <span class="toggle-label">Distance Rings</span>
            </label>

            <p class="group-label" id="map-layers-note" hidden></p>
            <button id="btn-audio" class="btn-icon" title="Play an ambient soundtrack of slow harmonies, distant bells and deep undertones" aria-pressed="false" aria-controls="sound-controls">
              ♫ Soundtrack: Off
            </button>
            <div id="sound-controls" class="sound-controls" hidden>
              <label>Volume <input id="sound-volume" type="range" min="0" max="100" value="35" aria-label="Soundtrack volume" /><output id="sound-volume-value">35%</output></label>
              <label title="Adds a colder, more dissonant undertone">Intensity <input id="sound-intensity" type="range" min="0" max="100" value="45" aria-label="Soundtrack intensity" /><output id="sound-intensity-value">45%</output></label>
            </div>

            <button id="btn-exposure" class="btn-icon" title="Eye exposure adapts to bright foreground objects. Enhanced exposure keeps a brighter, fixed setting." aria-pressed="false">
              🌙 Eye Exposure
            </button>
            <button id="btn-sky-source" class="btn-icon" title="Switch between the 3D survey-based Milky Way and the ESO sky photograph" aria-pressed="false">
              Galaxy: Render
            </button>
            <details class="galaxy-sources">
              <summary>Dust &amp; galaxy data</summary>
              <div id="dust-controls">
                <label class="toggle-switch">
                  <input type="checkbox" id="chk-dust-detail" checked aria-describedby="dust-note">
                  <span class="slider"></span>
                  <span class="toggle-label">Fine dust detail</span>
                </label>
                <p id="dust-note">Use <a href="https://irsa.ipac.caltech.edu/data/Planck/release_2/all-sky-maps/foregrounds.html" target="_blank" rel="noopener noreferrer">Planck GNILC</a> opacity to refine the shape of nearby clouds. Cloud distances come from the 3D map.</p>
                <p id="dust-status" role="status"></p>
                <button id="btn-retry-dust" class="btn-icon" hidden>Retry dust data</button>
              </div>
              <p>Milky Way dust from <a href="https://zenodo.org/records/10658339" target="_blank" rel="noopener noreferrer">Edenhofer et al.</a>
                (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>), resampled in 3D.</p>
              <p>Spiral arms from <a href="https://arxiv.org/abs/1910.03357" target="_blank" rel="noopener noreferrer">Reid et al.</a></p>
              <p>Andromeda dust from <a href="https://www.astro.princeton.edu/~draine/m31dust/m31dust.html" target="_blank" rel="noopener noreferrer">Draine et al.</a></p>
            </details>
          </div>
        </div>
        </details>
      </header>

      <!-- SEARCH BAR -->
      <div class="exploration-toolbar">
      <div class="search-container">
        <div class="search-box">
          <span class="search-icon">🔍</span>
          <input type="text" id="search-input" aria-label="Search celestial objects" role="combobox" aria-controls="search-results" aria-autocomplete="list" aria-expanded="false" placeholder="Search planets, stars, galaxies…  [/]" autocomplete="off" />
          <div id="search-results" role="listbox" aria-label="Matching objects" class="search-results hidden"></div>
        </div>
      </div>

      <button id="btn-return-focus" title="Resume the original orbit or sky heading at this zoom" hidden>Return to focus</button>
      <details class="axis-hud-panel" id="orientation-options" name="camera-panel">
        <summary class="axis-hud-title">
          <span>Orientation</span>
          <span id="axis-telemetry-readout" class="axis-telemetry-readout"></span>
        </summary>
        <div class="orientation-body">
        <p id="navigation-hint"></p>
        <label class="toggle-switch guide-toggle" title="Trace the directions parallel to both planes on the sky">
          <input type="checkbox" id="chk-plane-guides">
          <span class="slider"></span>
          <span>Show <span class="guide-galactic">Galactic</span> and <span class="guide-ecliptic">ecliptic</span> horizons</span>
        </label>
        <div class="axis-btn-row">
          <span class="axis-label">Look 5°</span>
          <button id="btn-yaw-left" class="btn-axis" title="Look left (←)">← Left</button>
          <button id="btn-yaw-right" class="btn-axis" title="Look right (→)">Right →</button>
          <button id="btn-pitch-up" class="btn-axis" title="Look up (↑)">↑ Up</button>
          <button id="btn-pitch-dn" class="btn-axis" title="Look down (↓)">↓ Down</button>
        </div>
        <div class="axis-btn-row" id="roll-controls" hidden>
          <span class="axis-label">Roll 5°</span>
          <button id="btn-roll-ccw" class="btn-axis" title="Roll counterclockwise (Q)">↶ Q</button>
          <button id="btn-roll-cw" class="btn-axis" title="Roll clockwise (E)">↷ E</button>
          <button id="btn-axis-reset" class="btn-axis" title="Level the horizon (R)">Reset roll</button>
          <span id="roll-readout"></span>
        </div>
        <div class="view-angle-controls">
          <span id="elevation-label">Orbit view</span>
          <button class="btn-axis" data-elevation="75" title="Look down at the current focus without changing distance">Above</button>
          <button class="btn-axis" data-elevation="0" title="View the current focus at the selected coordinate plane">Level</button>
          <button class="btn-axis" data-elevation="-45" title="Look up at the current focus without changing distance">Below</button>
        </div>
        <div class="view-angle-controls">
          <label for="view-fov">Field of view</label>
          <input id="view-fov" type="range" min="0" max="100" step="0.1" value="93.4" aria-label="Field of view" />
          <output id="view-fov-value" for="view-fov">55°</output>
        </div>
        </div>
      </details>
      </div>
      <div class="sky-credit hidden" id="sky-credit">
        Milky Way: <a href="https://www.eso.org/public/images/eso0932a/" target="_blank" rel="noopener noreferrer">ESO/S. Brunier</a>
        · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>
      </div>
      </div>

      <!-- PLANET NAVIGATION AND SPECTRAL FILTER -->
      <nav class="planet-nav" id="planet-nav" aria-label="Explore the Solar System">
        <div class="planet-nav-heading">
          <span>Solar System</span>
          <button id="btn-orbit-date" type="button" aria-label="Set orbital date and playback"><time id="orbit-date"></time></button>
          <small>Positions to scale · bodies enlarged</small>
        </div>
        <div class="planet-nav-items">
          ${PLANET_EPHEMERIS.map((planet, index) => `<button class="planet-stop" data-planet="${planet.id}" style="--planet-colour:${planet.color}" title="Inspect ${planet.name}">
            <span class="planet-swatch planet-swatch-${planet.id}"></span><span>${planet.name}</span><small>${String(index + 1).padStart(2,'0')}</small>
          </button>`).join('')}
        </div>
      </nav>
      <div class="spectral-filter-bar">
        <span class="filter-title">Filter Spectral Class:</span>
        <button class="btn-spectral active" data-class="ALL">ALL</button>
        <button class="btn-spectral" data-class="O" style="--sc-color: #9bb0ff">O</button>
        <button class="btn-spectral" data-class="B" style="--sc-color: #aabfff">B</button>
        <button class="btn-spectral" data-class="A" style="--sc-color: #cad7ff">A</button>
        <button class="btn-spectral" data-class="F" style="--sc-color: #f8f7ff">F</button>
        <button class="btn-spectral" data-class="G" style="--sc-color: #fff4ea">G (Sol)</button>
        <button class="btn-spectral" data-class="K" style="--sc-color: #ffd2a1">K</button>
        <button class="btn-spectral" data-class="M" style="--sc-color: #ffa06d">M</button>
        <button class="btn-spectral" data-class="BD" style="--sc-color: #d24836" title="L, T, Y Brown Dwarfs">🟤 BD (L/T/Y)</button>
      </div>

      <!-- HOVER TOOLTIP -->
      <div id="tooltip" class="tooltip hidden"></div>

      <!-- OBJECT DETAIL SIDEBAR / MODAL -->
      <div id="detail-modal" class="detail-modal hidden" role="region" aria-label="Object details">
        <button id="btn-close-modal" class="btn-close" aria-label="Close object details">&times;</button>
        <div id="modal-content"></div>
      </div>
    `;

    this.guideLayer = this.uiContainer.querySelector<SVGSVGElement>('#plane-guides')!;
    document.getElementById('labels-container')!.before(this.guideLayer);
    this.tooltipElem = document.getElementById('tooltip')!;
    this.modalElem = document.getElementById('detail-modal')!;
    this.searchInput = document.getElementById('search-input') as HTMLInputElement;
    this.searchResultsElem = document.getElementById('search-results')!;
    this.bindUIEvents();
  }

  /** Space available to a centred outline after allowing for the controls
   * and the catalogue entry beside the view (or below it on phones). */
  private outlineBounds() {
    const { clientWidth: width, clientHeight: height } = this.uiContainer;
    const top = this.uiContainer.querySelector('.top-controls')!.getBoundingClientRect().bottom;
    const panel = this.modalElem.getBoundingClientRect();
    const bottom = this.uiContainer.querySelector('.spectral-filter-bar')!.getBoundingClientRect().top;
    const available = (room: number, size: number) => Math.min(0.75, Math.max(0.24, 2 * (room - 14) / size - 1));
    const beside = panel.width > 0 && panel.left > width / 2;
    return {
      top: available(height - top, height),
      right: beside ? available(panel.left, width) : 0.75,
      bottom: available(!beside && panel.height ? panel.top : bottom, height)
    };
  }

  private updatePlaneGuides() {
    const { camera, planeAlignment } = this.engine;
    const { clientWidth: width, clientHeight: height } = this.uiContainer;
    const top = this.uiContainer.querySelector('.top-controls')!.getBoundingClientRect().bottom + 22;
    const bottom = this.uiContainer.querySelector(this.engine.solSystemRenderer.group.visible
      ? '.planet-nav' : '.spectral-filter-bar')!.getBoundingClientRect().top - 10;
    let caption: { x: number; y: number } | undefined;
    for (const plane of ['galactic', 'ecliptic'] as const) {
      const group = this.guideLayer.querySelector<SVGGElement>(`[data-plane="${plane}"]`)!;
      const line = projectHorizon(camera, planeAlignment, plane, width, height);
      if (!line) { group.style.display = 'none'; continue; }
      group.style.display = '';
      const [start, end] = line;
      const path = `M${start.x},${start.y} L${end.x},${end.y}`;
      const outline = group.querySelector('path')!;
      if (outline.getAttribute('d') !== path) outline.setAttribute('d', path);
      // Place each caption along its line in space left by the toolbars.
      const label = group.querySelector('text')!;
      const locations = plane === 'galactic' ? [0.16,0.25,0.76,0.6,0.4] : [0.76,0.67,0.27,0.58,0.42];
      let shown = false;
      for (const t of locations) {
        const x = start.x + (end.x-start.x)*t, y = start.y + (end.y-start.y)*t - 8;
        if (y < top || y > bottom || x < 24 || x > width - 24) continue;
        const centre = Math.max(54, Math.min(width - 54, x));
        if (caption && Math.abs(centre - caption.x) < 88 && Math.abs(y - caption.y) < 18) continue;
        caption = { x: centre, y };
        const left = String(centre);
        if (label.getAttribute('x') !== left) label.setAttribute('x', left);
        if (label.getAttribute('y') !== String(y)) label.setAttribute('y', String(y));
        shown = true;
        break;
      }
      label.style.display = shown ? '' : 'none';
    }
  }

  private syncPlanetControls() {
    const visible = this.engine.solSystemRenderer.group.visible;
    const sky = this.engine.viewMode === 'realistic';
    const layers = visible ? 'solar' : sky ? 'sky' : 'map';
    if (this.lastLayers === layers) return;
    this.lastLayers = layers;
    const note = document.getElementById('map-layers-note')!;
    document.getElementById('planet-nav')!.hidden = !visible;
    for (const id of ['chk-planet-orbits', 'chk-planet-labels']) {
      (document.getElementById(id) as HTMLInputElement).disabled = !visible;
    }
    note.hidden = visible;
    note.textContent = sky ? 'The grid and rings are map layers. Choose Sol Planetary Zoom for planets and orbits.'
      : 'Choose Sol Planetary Zoom for planet labels and orbits.';
  }

  private updateOrientationTelemetry() {
    const direction = this.engine.camera.getWorldDirection(new Vector3());
    const altitude = Math.asin(Math.min(1, Math.max(-1, direction.y))) * 180 / Math.PI;
    const azimuth = (Math.atan2(-direction.z, direction.x) * 180 / Math.PI + 360) % 360;
    const az = Math.hypot(direction.x, direction.z) < 1e-8 ? '—' : (Math.round(azimuth * 10) / 10 % 360).toFixed(1) + '°';
    const alt = (Math.abs(altitude) < 0.05 ? 0 : altitude).toFixed(1) + '°';
    const text = (id: string, value: string) => {
      const node = document.getElementById(id)!;
      if (node.textContent !== value) node.textContent = value;
    };
    text('axis-telemetry-readout', `Az ${az}   Alt ${alt}`);
    text('roll-readout', `${(this.engine.cameraRoll * 180 / Math.PI).toFixed(1)}°`);
    const fov = this.engine.targetCameraFov;
    const slider = document.getElementById('view-fov') as HTMLInputElement;
    const sliderValue = Math.log(fov / 0.05) / Math.log(1800) * 100;
    if (Math.abs(slider.valueAsNumber - sliderValue) > 0.051) slider.valueAsNumber = sliderValue;
    const fovText = fov.toFixed(fov < 1 ? 2 : 1) + '°';
    text('view-fov-value', fovText);
    if (slider.getAttribute('aria-valuetext') !== fovText) slider.setAttribute('aria-valuetext', fovText);
    const radius = this.engine.cameraRadius;
    const au = radius / LY_PER_AU;
    const distance = radius < 0.01
      ? au < 0.1 ? `${Math.round(au * 149597870).toLocaleString()} km` : `${au.toFixed(2)} AU`
      : `${radius.toLocaleString(undefined, { maximumFractionDigits: 2 })} ly`;
    const map = this.engine.viewMode === 'realistic' ? 'Sky from Sol' :
      this.engine.viewMode === 'logarithmic' ? 'Compressed map' : `Orbit · ${distance}`;
    text('map-readout', `${map}  ·  FOV ${this.engine.cameraFov.toFixed(this.engine.cameraFov < 1 ? 2 : 1)}°`);
  }

  private syncEngineControls() {
    const mark = (button: Element, active: boolean) => {
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    };
    const modes = { linear: 'btn-mode-easy', logarithmic: 'btn-mode-log', realistic: 'btn-mode-real' };
    Object.values(modes).forEach(id => mark(document.getElementById(id)!, id === modes[this.engine.viewMode]));
    const presets = {
      sol_center: 'btn-view-sol', galactic_center: 'btn-center-galactic-center',
      look_galactic_pole: 'btn-top-g-pole', ecliptic_north: 'btn-top-e-pole'
    };
    Object.entries(presets).forEach(([preset,id]) => mark(document.getElementById(id)!, preset === this.engine.activePreset));
    document.querySelectorAll<HTMLElement>('[data-navigation]').forEach(button => mark(button, button.dataset.navigation === this.engine.navigationMode));
    const free = this.engine.navigationMode === 'free';
    const sky = this.engine.viewMode === 'realistic';
    document.getElementById('btn-return-focus')!.hidden = !this.engine.lookingAway;
    document.getElementById('roll-controls')!.hidden = !free;
    document.querySelectorAll<HTMLButtonElement>('#roll-controls button').forEach(button => button.disabled = !free);
    const reference = this.engine.planeAlignment === 'galactic'
      ? 'Galactic plane · 0° toward the Galactic centre'
      : 'Ecliptic (Solar System) · 0° toward the March equinox';
    const help = free ? 'Drag to turn in place. Q and E roll the camera.'
      : 'Drag with either button or use the arrows. Azimuth increases to the left. Altitude is positive above the plane.';
    document.getElementById('navigation-hint')!.textContent = `${reference}. ${help}`;
    document.getElementById('elevation-label')!.textContent = sky ? 'Sky altitude' : 'Orbit view';
    document.querySelectorAll<HTMLButtonElement>('[data-elevation]').forEach(button => {
      const angle = Number(button.dataset.elevation);
      button.textContent = sky ? `${angle > 0 ? '+' : ''}${angle}°` : angle > 0 ? 'Above' : angle < 0 ? 'Below' : 'Level';
      button.title = sky ? `Look at altitude ${angle}°` : `Orbit the current focus at an elevation of ${angle}°`;
    });
    const rings = document.getElementById('chk-rings') as HTMLInputElement;
    rings.checked = !sky && this.engine.gridRenderer.ringsVisible;
    rings.disabled = sky;
    const grid = document.getElementById('chk-grid') as HTMLInputElement;
    grid.checked = !sky && this.engine.gridRenderer.gridVisible;
    grid.disabled = sky;
    this.syncPlanetControls();
    (document.getElementById('chk-planet-orbits') as HTMLInputElement).checked = this.engine.solSystemRenderer.orbitsVisible;
    (document.getElementById('chk-constellations') as HTMLInputElement).checked = this.engine.constellationRenderer.group.visible;
    document.querySelectorAll<HTMLElement>('.btn-spectral').forEach(button => mark(button, button.dataset.class === this.engine.spectralFilter));
    document.querySelectorAll<HTMLElement>('[data-planet]').forEach(button => mark(button, button.dataset.planet === this.engine.focusedPlanetId));
    this.updateOrientationTelemetry();
    const enhanced = this.engine.observationMode === 'enhancedOptical';
    const exposure = document.getElementById('btn-exposure')!;
    exposure.textContent = enhanced ? '📷 Enhanced Exposure' : '🌙 Eye Exposure';
    exposure.classList.toggle('active', enhanced);
    exposure.setAttribute('aria-pressed', String(enhanced));
    const playButton = document.getElementById('simulation-play')!;
    playButton.textContent = this.engine.simulationPlaying ? 'Pause' : 'Play';
    playButton.classList.toggle('active', this.engine.simulationPlaying);
    (document.getElementById('simulation-speed') as HTMLSelectElement).value = String(this.engine.simulationSpeed);
    this.updateSimulationReadout();
    this.syncDustControls();
  }

  private syncDustControls() {
    const dust = this.engine.localDust;
    const { uSurveyReady, uPlaneReady, uDustStructure } = dust.uniforms;
    const complete = uPlaneReady.value && !!uDustStructure.value;
    const detail = document.getElementById('chk-dust-detail') as HTMLInputElement;
    document.getElementById('dust-controls')!.hidden = this.engine.milkyWay.mode === 'photo';
    detail.checked = dust.detailEnabled;
    detail.disabled = !uDustStructure.value;
    document.getElementById('btn-retry-dust')!.hidden = dust.loading || complete;
    const status = document.getElementById('dust-status')!;
    status.hidden = complete;
    const message = dust.loading ? 'Loading dust surveys…'
      : !uSurveyReady.value ? 'Using modelled dust. Survey data unavailable.'
      : !uPlaneReady.value ? 'Using the lower-resolution all-sky map.'
      : 'Using the 3D map. Planck detail unavailable.';
    if (!complete && status.textContent !== message) status.textContent = message;
  }

  private updateSimulationReadout() {
    const date = this.engine.simulationDate.toISOString().slice(0, 10);
    const input = document.getElementById('simulation-date') as HTMLInputElement;
    if (input !== document.activeElement && input.value !== date) input.value = date;
    const clock = document.getElementById('orbit-date') as HTMLTimeElement;
    if (clock.dateTime !== date) {
      clock.dateTime = date;
      clock.textContent = date;
    }
    const distance = this.modalElem.querySelector<HTMLElement>('[data-planet-distance]');
    const planet = distance && this.engine.solSystemRenderer.planetsMap.get(distance.dataset.planetDistance!);
    if (distance && planet) {
      const value = planetDistance(planet.mesh.position);
      if (distance.textContent !== value) distance.textContent = value;
    }
  }

  private bindUIEvents() {
    const click = (id: string, handler: () => void) => document.getElementById(id)!.addEventListener('click', handler);
    click('btn-mode-easy', () => this.engine.setViewMode('linear'));
    click('btn-mode-log', () => this.engine.setViewMode('logarithmic'));
    click('btn-mode-real', () => this.engine.setPresetViewpoint('realistic_sky'));
    click('btn-center-galactic-center', () => this.engine.setPresetViewpoint('galactic_center'));
    click('btn-turn-180', () => this.engine.turnAround180());
    click('btn-top-g-pole', () => this.engine.setPresetViewpoint('look_galactic_pole'));
    click('btn-top-e-pole', () => this.engine.setPresetViewpoint('ecliptic_north'));
    click('btn-view-galaxy', () => {
      this.closeMenus();
      this.showGalacticView('milky_way');
    });
    click('btn-view-sol', () => this.engine.setPresetViewpoint('sol_center'));
    click('btn-return-focus', () => this.engine.returnToFocus());
    document.querySelectorAll<HTMLButtonElement>('[data-navigation]').forEach(button => {
      button.addEventListener('click', () => this.engine.setNavigationMode(button.dataset.navigation as NavigationMode));
    });

    const simulationDate = document.getElementById('simulation-date') as HTMLInputElement;
    simulationDate.addEventListener('change', () => {
      if (simulationDate.validity.valid) this.engine.setSimulationDate(new Date(simulationDate.valueAsNumber));
    });
    simulationDate.addEventListener('blur', () => this.updateSimulationReadout());
    document.getElementById('btn-orbit-date')!.addEventListener('click', () => {
      (document.getElementById('navigation-options') as HTMLDetailsElement).open = true;
      simulationDate.focus();
    });
    document.getElementById('simulation-play')!.addEventListener('click', () => this.engine.setSimulationPlaying(!this.engine.simulationPlaying));
    document.getElementById('simulation-speed')!.addEventListener('change', event => {
      this.engine.setSimulationSpeed(Number((event.currentTarget as HTMLSelectElement).value));
    });
    document.getElementById('simulation-today')!.addEventListener('click', () => {
      this.engine.setSimulationPlaying(false);
      this.engine.setSimulationDate(new Date());
    });

    // SINGLE AXIS TILT HUD BUTTON EVENTS
    document.querySelectorAll<HTMLButtonElement>('[data-elevation]').forEach(button => {
      button.addEventListener('click', () => this.engine.setOrbitElevation(Number(button.dataset.elevation)));
    });
    document.getElementById('view-fov')!.addEventListener('input', event => {
      this.engine.setFieldOfView(0.05 * Math.pow(1800,Number((event.target as HTMLInputElement).value)/100));
    });
    document.getElementById('btn-pitch-up')!.addEventListener('click', () => this.engine.adjustPitch(5));
    document.getElementById('btn-pitch-dn')!.addEventListener('click', () => this.engine.adjustPitch(-5));
    document.getElementById('btn-yaw-left')!.addEventListener('click', () => this.engine.adjustYaw(-5));
    document.getElementById('btn-yaw-right')!.addEventListener('click', () => this.engine.adjustYaw(5));
    document.getElementById('btn-roll-ccw')!.addEventListener('click', () => this.engine.adjustRoll(-5));
    document.getElementById('btn-roll-cw')!.addEventListener('click', () => this.engine.adjustRoll(5));
    document.getElementById('btn-axis-reset')!.addEventListener('click', () => this.engine.resetOrientation());

    // KEYBOARD SHORTCUTS FOR AXIS TILT AND SEARCH FOCUS
    window.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (document.activeElement === this.searchInput) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          this.moveSearchSelection(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          this.selectTopSearchMatch();
        } else if (e.key === 'Escape') {
          this.dismissSearch();
          this.searchInput.blur();
        }
        return;
      }
      if (e.key === 'Escape') {
        const open = document.querySelector<HTMLDetailsElement>('details[name="camera-panel"][open]');
        if (open) {
          open.open = false;
          open.querySelector('summary')!.focus();
        } else {
          this.modalElem.classList.add('hidden');
        }
        return;
      }

      const active = document.activeElement as HTMLElement | null;
      if (active && this.searchResultsElem.contains(active)) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const editableSelector = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';
      if (active?.closest(editableSelector) || target?.closest(editableSelector) || active?.isContentEditable || target?.isContentEditable) return;

      if (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) {
        e.preventDefault();
        this.searchInput.focus();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.engine.adjustPitch(5);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.engine.adjustPitch(-5);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        this.engine.adjustYaw(-5);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        this.engine.adjustYaw(5);
      } else if (e.key.toLowerCase() === 'q') {
        this.engine.adjustRoll(-5);
      } else if (e.key.toLowerCase() === 'e') {
        this.engine.adjustRoll(5);
      } else if (e.key.toLowerCase() === 'r') {
        this.engine.resetOrientation();
      }
    });

    const chkStarLabels = document.getElementById('chk-star-labels') as HTMLInputElement;
    chkStarLabels.addEventListener('change', (e) => {
      this.labelOverlay.showStars = (e.target as HTMLInputElement).checked;
    });
    const chkPlanetLabels = document.getElementById('chk-planet-labels') as HTMLInputElement;
    chkPlanetLabels.addEventListener('change', () => { this.labelOverlay.showPlanets = chkPlanetLabels.checked; });

    const chkConstellations = document.getElementById('chk-constellations') as HTMLInputElement;
    chkConstellations.addEventListener('change', () => this.engine.constellationRenderer.setVisible(chkConstellations.checked));

    const chkPlanetOrbits = document.getElementById('chk-planet-orbits') as HTMLInputElement;
    chkPlanetOrbits.addEventListener('change', (e) => {
      this.engine.solSystemRenderer.setOrbitsVisible((e.target as HTMLInputElement).checked);
    });

    const guides = document.getElementById('chk-plane-guides') as HTMLInputElement;
    guides.addEventListener('change', () => {
      this.guideLayer.style.display = guides.checked ? '' : 'none';
      if (guides.checked) this.updatePlaneGuides();
    });
    const grid = document.getElementById('chk-grid') as HTMLInputElement;
    grid.addEventListener('change', () => this.engine.gridRenderer.setGridVisible(grid.checked));
    const chkRings = document.getElementById('chk-rings') as HTMLInputElement;
    chkRings.addEventListener('change', (e) => {
      this.engine.gridRenderer.setRingsVisible((e.target as HTMLInputElement).checked);
    });

    const btnAudio = document.getElementById('btn-audio') as HTMLButtonElement;
    btnAudio.addEventListener('click', async () => {
      btnAudio.disabled = true;
      try {
        const isPlaying = await this.audioEngine.toggleAudio();
        btnAudio.textContent = isPlaying ? '♫ Soundtrack: On' : '♫ Soundtrack: Off';
        btnAudio.classList.toggle('active', isPlaying);
        btnAudio.setAttribute('aria-pressed', String(isPlaying));
        document.getElementById('sound-controls')!.hidden = !isPlaying;
      } catch (error) {
        btnAudio.textContent = 'Sound unavailable · Retry';
        console.warn('Unable to start soundtrack.', error);
      } finally {
        btnAudio.disabled = false;
      }
    });
    document.getElementById('sound-volume')!.addEventListener('input', event => {
      const value = Number((event.target as HTMLInputElement).value);
      this.audioEngine.setVolume(value/100);
      document.getElementById('sound-volume-value')!.textContent = `${value}%`;
    });
    document.getElementById('sound-intensity')!.addEventListener('input', event => {
      const value = (event.target as HTMLInputElement).valueAsNumber;
      this.audioEngine.setIntensity(value / 100);
      document.getElementById('sound-intensity-value')!.textContent = `${value}%`;
    });
    window.addEventListener('pagehide', () => {
      this.audioEngine.dispose();
      btnAudio.textContent = '♫ Soundtrack: Off';
      btnAudio.classList.remove('active');
      btnAudio.setAttribute('aria-pressed','false');
      document.getElementById('sound-controls')!.hidden = true;
    });

    document.getElementById('chk-dust-detail')!.addEventListener('change', event => {
      this.engine.localDust.detailEnabled = (event.target as HTMLInputElement).checked;
    });
    document.getElementById('btn-retry-dust')!.addEventListener('click', () => void this.engine.loadLocalDust());

    const btnExposure = document.getElementById('btn-exposure')!;
    document.querySelectorAll<HTMLButtonElement>('[data-planet]').forEach(button => {
      button.addEventListener('click', () => this.selectAndFocus('planet', button.dataset.planet!));
    });
    const btnSkySource = document.getElementById('btn-sky-source') as HTMLButtonElement;
    btnSkySource.addEventListener('click', async () => {
      const mode = this.engine.milkyWay.mode === 'render' ? 'photo' : 'render';
      btnSkySource.disabled = true;
      btnSkySource.textContent = mode === 'photo' ? 'Loading photograph…' : 'Galaxy: Render';
      try {
        await this.changeSkySource(mode);
      } catch (error) {
        btnSkySource.textContent = 'Photo unavailable · Retry';
        console.warn('Unable to load the reference photograph.', error);
      } finally {
        btnSkySource.disabled = false;
      }
    });
    btnExposure.addEventListener('click', () => {
      const enhanced = this.engine.observationMode === 'darkAdaptedEye';
      this.engine.setObservationMode(enhanced ? 'enhancedOptical' : 'darkAdaptedEye');
    });

    const spectralBtns = document.querySelectorAll('.btn-spectral');
    spectralBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const specClass = btn.getAttribute('data-class') || 'ALL';
        this.engine.setSpectralFilter(specClass);
      });
    });

    document.getElementById('btn-close-modal')!.addEventListener('click', () => {
      this.modalElem.classList.add('hidden');
    });

    this.searchInput.addEventListener('input', () => {
      this.handleSearch(this.searchInput.value);
    });
    this.searchInput.addEventListener('focus', () => {
      this.closeMenus();
      this.handleSearch(this.searchInput.value);
    });
    this.searchInput.addEventListener('blur', () => this.dismissSearch());
    // Keep the input focused until the selected result's click has run.
    this.searchResultsElem.addEventListener('mousedown', event => event.preventDefault());

    document.addEventListener('pointerdown', event => {
      if (event.target instanceof Element && !event.target.closest('details[name="camera-panel"], #btn-orbit-date')) this.closeMenus();
    });
  }

  private closeMenus() {
    document.querySelectorAll<HTMLDetailsElement>('details[name="camera-panel"][open]').forEach(menu => menu.open = false);
  }

  private dismissSearch() {
    this.searchResultsElem.classList.add('hidden');
    this.searchInput.removeAttribute('aria-activedescendant');
    this.searchInput.setAttribute('aria-expanded', 'false');
  }

  private moveSearchSelection(delta: number) {
    const options = [...this.searchResultsElem.querySelectorAll<HTMLElement>('.search-item')];
    if (!options.length) return;
    const active = options.findIndex(option => option.getAttribute('aria-selected') === 'true');
    const index = active < 0 ? (delta > 0 ? 0 : options.length - 1) : (active + delta + options.length) % options.length;
    options.forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
    this.searchInput.setAttribute('aria-activedescendant', options[index].id);
    options[index].scrollIntoView({ block: 'nearest' });
  }

  private showGalacticView(view: GalacticView) {
    this.modalElem.classList.add('hidden');
    void this.changeSkySource('render');
    this.engine.inspectGalacticView(view);
  }

  private async changeSkySource(mode: 'photo' | 'render') {
    await this.engine.setMilkyWayMode(mode);
    const photo = this.engine.milkyWay.mode === 'photo';
    const button = document.getElementById('btn-sky-source')!;
    button.textContent = photo ? 'Galaxy: Photo' : 'Galaxy: Render';
    button.setAttribute('aria-pressed', String(photo));
    document.getElementById('sky-credit')!.classList.toggle('hidden', !photo);
    this.syncDustControls();
  }

  private handleSearch(query: string) {
    this.dismissSearch();
    if (!query.trim()) {
      this.searchResultsElem.replaceChildren();
      return;
    }

    const matches = searchCatalogue(query).slice(0, 8);
    if (matches.length === 0) {
      this.searchResultsElem.innerHTML = '<div class="search-item-empty" role="status">No celestial objects found</div>';
    } else {
      this.searchResultsElem.replaceChildren(...matches.map((match, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'match-' + index;
        button.setAttribute('role', 'option');
        button.setAttribute('aria-selected', 'false');
        button.tabIndex = -1;
        button.className = 'search-item';
        button.dataset.id = match.id;
        button.dataset.type = match.type;
        const name = document.createElement('span');
        name.className = 'item-name';
        name.textContent = match.name;
        const label = document.createElement('span');
        label.className = 'item-badge';
        label.textContent = match.label;
        button.append(name, label);
        button.addEventListener('click', () => {
          if (match.type === 'viewpoint') {
            this.showGalacticView(match.id);
          } else {
            this.selectAndFocus(match.type, match.id);
          }
          this.dismissSearch();
          this.searchInput.value = '';
          this.searchInput.blur();
        });
        return button;
      }));
    }

    this.searchResultsElem.classList.remove('hidden');
    this.searchInput.setAttribute('aria-expanded', 'true');
  }

  private selectTopSearchMatch() {
    if (this.searchResultsElem.classList.contains('hidden') || !this.searchInput.value.trim()) return;
    const selected = this.searchResultsElem.querySelector<HTMLButtonElement>('[aria-selected="true"]');
    (selected ?? this.searchResultsElem.querySelector<HTMLButtonElement>('.search-item'))?.click();
  }

  private selectAndFocus(type: SelectedObjectType, id: string) {
    const selection = this.engine.resolveSelection(type, id);
    if (!selection) return;
    if (selection.type === 'star' && !matchesSpectralFilter(selection.data, this.engine.spectralFilter)) {
      this.engine.setSpectralFilter('ALL');
    }
    if (type === 'constellation') {
      this.engine.setSpectralFilter('ALL');
      this.engine.constellationRenderer.setVisible(true);
      // Lay out the details first so the camera fits the entire outline
      // in the exposed area of the map.
      this.showDetailModal(selection);
      this.engine.focusObject(type, id);
      return;
    }
    this.engine.focusObject(type, id);
    const current = this.engine.resolveSelection(type, id);
    if (current) this.showDetailModal(current);
  }

  private bindEngineCallbacks() {
    this.engine.onHoverObject = (hovered, screenPos) => {
      if (!hovered) {
        this.tooltipElem.classList.add('hidden');
        return;
      }

      const { type, data, position } = hovered;
      const spectral = type === 'star' ? data.spectral : undefined;
      let facts: [string, string][];
      if (type === 'planet') {
        facts = [['Type', planetKind(data.id)], ['Distance from Sun', planetDistance(position)]];
      } else if (type === 'constellation') {
        facts = [['Type', 'Constellation'], ['Stars in outline', String(new Set(data.lines.flat()).size)]];
      } else {
        const classification = type === 'star'
          ? data.stellarType ?? (data.isBrownDwarf ? 'Brown dwarf' : 'Star')
          : DEEP_SPACE_LABELS[data.type];
        facts = [['Type', classification], ['Distance from Sol', `${data.dist.toLocaleString()} ly`], ['Region', data.constellation]];
      }

      this.tooltipElem.innerHTML = `
        <div class="tooltip-header">
          <span class="tooltip-title">${data.name}</span>
          ${spectral ? `<span class="spec-badge" style="background:${getSpectralCssColor(spectral)}">${spectral}</span>` : ''}
        </div>
        <div class="tooltip-body">
          ${facts.map(([label, value]) => `<span>${label}: <strong>${value}</strong></span>`).join('')}
        </div>
      `;

      this.tooltipElem.classList.remove('hidden');
      const place = (p: number, size: number, limit: number) =>
        Math.max(6, p + size + 21 > limit ? p - size - 15 : p + 15);
      const { offsetWidth, offsetHeight } = this.tooltipElem;
      this.tooltipElem.style.left = place(screenPos.x, offsetWidth, innerWidth) + 'px';
      this.tooltipElem.style.top = place(screenPos.y, offsetHeight, innerHeight) + 'px';
    };

    this.engine.onSelectObject = (selection) => {
      this.showDetailModal(selection);
    };
  }

  private showDetailModal(selection: ObjectSelection) {
    const { type, data, position } = selection;
    const content = document.getElementById('modal-content')!;
    this.closeMenus();
    content.scrollTop = 0;
    this.tooltipElem.classList.add('hidden');

    if (type === 'planet') {
      const appearance = PLANET_APPEARANCE[data.id];
      const period = data.periodYears < 2 ? `${Math.round(data.periodYears * 365.25)} days` : `${data.periodYears.toFixed(1)} years`;
      content.innerHTML = `
        <div class="modal-header planet-detail-header" style="--planet-colour:${data.color}">
          <span class="modal-type-badge">${appearance.kind}</span><h2>${data.name}</h2>
          <p class="planet-detail-subtitle">Solar System / ${planetKind(data.id)}</p>
        </div>
        <p class="modal-description">${appearance.summary}</p>
        <div class="modal-grid">
          ${stat('Diameter', `${Math.round(data.radiusKm * 2).toLocaleString()} km`)}
          <div class="stat-box"><span class="stat-label">Distance from Sun</span><span class="stat-value" data-planet-distance="${data.id}">${planetDistance(position)}</span></div>
          ${stat('Orbital period', period)}
          ${stat('Orbital inclination', `${data.i.toFixed(2)}°`)}
        </div>
        <p class="planet-model-note">
          ${appearance.surfaceCredit ? `Surface map from ${appearance.surfaceCredit}.` : 'Procedural surface detail.'}
          Planet enlarged for visibility. Scroll or pinch to zoom.
        </p>
        <div class="modal-actions"><button id="btn-inspect-planet" class="btn-action">Inspect ${data.name}</button><button id="btn-planet-home" class="btn-action secondary-action">Solar System</button></div>
      `;
      document.getElementById('btn-inspect-planet')!.addEventListener('click', () => {
        this.engine.focusPlanet(data.id);
        this.modalElem.classList.add('hidden');
      });
      document.getElementById('btn-planet-home')!.addEventListener('click', () => {
        this.engine.setPresetViewpoint('sol_center');
        this.modalElem.classList.add('hidden');
      });
    } else {
      const facts: string[] = [];
      let kind: string;
      let description = '';
      let notes = '';
      let spectralBadge = '';

      if (type === 'star') {
        kind = data.isBrownDwarf ? 'Brown dwarf' : 'Star';
        description = data.description;
        spectralBadge = `<span class="spec-badge-lg" style="background:${getSpectralCssColor(data.spectral)}">${data.spectral}</span>`;
        facts.push(
          stat('Classification', data.stellarType ?? kind),
          stat('Distance from Sol', `${data.dist.toLocaleString()} ly`),
          stat('Region', data.constellation),
          stat('Apparent magnitude', data.mag)
        );
        if (data.temp !== undefined) facts.push(stat('Surface temperature', `${data.temp.toLocaleString()} K (${Math.round(data.temp - 273.15)}°C)`));
        if (data.metallicity !== undefined) facts.push(stat('Metallicity [Fe/H]', `${data.metallicity >= 0 ? '+' : ''}${data.metallicity} dex`));
        if (data.ageGyr !== undefined) facts.push(stat('Stellar age', `${data.ageGyr} Gyr`));
        if (data.lum !== undefined) facts.push(stat('Luminosity', `${data.lum} L☉`));
        if (data.rotationPeriodDays !== undefined) facts.push(stat('Rotation period', `${data.rotationPeriodDays} days`));
        if (data.radialVelocityKmS !== undefined) facts.push(stat('Radial velocity', `${data.radialVelocityKmS > 0 ? '+' : ''}${data.radialVelocityKmS} km/s`));
        if (data.properMotionMasYr !== undefined) facts.push(stat('Proper motion', `${data.properMotionMasYr} mas/yr`));
        if (data.variableType) facts.push(stat('Variable class', data.variableType));
        if (data.exoplanets !== undefined) facts.push(stat('Known exoplanets', data.exoplanets));
        if (data.mag > 6.5) {
          notes += '<p class="modal-source">Below the unaided-eye sky limit. Use a 3D map to see its catalogue marker. Enhanced sky exposure shows stars down to magnitude 14.</p>';
        }
        if (data.source) {
          notes += `<p class="modal-source">Astrometry and visual magnitude from <a href="${data.source}" target="_blank" rel="noopener noreferrer">CDS/SIMBAD</a>. Distances are parallax-derived estimates.</p>`;
        }
      } else if (type === 'deepSpace') {
        kind = DEEP_SPACE_LABELS[data.type];
        description = data.description;
        const major = data.galaxy?.majorArcmin ?? data.angularSizeArcmin;
        const minor = data.galaxy?.minorArcmin ?? data.angularSizeMinorArcmin;
        facts.push(
          stat('Distance from Sol', `${data.dist.toLocaleString()} ly`),
          stat('Constellation', data.constellation),
          stat('Angular extent', minor ? `${major}′ × ${minor}′` : `${major}′`)
        );
        if (data.galaxy) {
          facts.push(
            stat('Morphology', data.galaxy.morphology),
            stat('Position angle', `${data.galaxy.positionAngleDeg}° east of north`),
            stat('Visual magnitude', `V ${data.galaxy.apparentMagnitudeV}`)
          );
          notes = `<p class="modal-source">Appearance data from ${data.galaxy.source}.</p>`;
        } else if (data.positionAngleDeg !== undefined) {
          facts.push(stat('Position angle', `${data.positionAngleDeg}° east of north`));
        }
      } else {
        kind = 'Constellation';
        const distances = outlineStars(data).map(star => star.dist);
        const format = (distance: number) => distance.toLocaleString(undefined, { maximumFractionDigits: 1 });
        facts.push(stat('Stars in outline', distances.length),
          stat('Distance range from Sol', `${format(Math.min(...distances))}–${format(Math.max(...distances))} ly`));
        description = 'Realistic Sky shows the pattern from Sol. Orbit it in 3D to see how far apart the stars are.';
      }

      content.innerHTML = `
        <div class="modal-header">
          <span class="modal-type-badge">${kind}</span>
          <h2>${data.name}</h2>
          ${spectralBadge}
        </div>
        <div class="modal-grid">${facts.join('')}</div>
        ${description ? `<p class="modal-description">${description}</p>` : ''}
        ${notes}
        <div class="modal-actions"><button id="btn-fly-focus" class="btn-action">🎯 Center Camera View</button></div>
      `;
      document.getElementById('btn-fly-focus')!.addEventListener('click', () => {
        this.modalElem.classList.add('hidden');
        this.engine.focusObject(type, data.id);
      });
    }
    this.modalElem.classList.remove('hidden');
  }
}
