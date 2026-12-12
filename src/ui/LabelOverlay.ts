import { Vector3 } from 'three';
import type { SpaceEngine, SelectedObjectType } from '../engine/SpaceEngine';
import { LY_PER_AU } from '../utils/ephemeris';
import { Anchor, Disc, Rect, obscured, placeLabel, planetLeader, projectAnchor } from './labelLayout';

type Label = {
  type: SelectedObjectType;
  id: string;
  name: string;
  meta?: string;
  colour?: string;
  anchor: Anchor;
  priority: number;
};

/** One layout pass for all celestial labels. Reserve the rendered discs, bright
 * stellar markers and open panels before placing any text. */
export class LabelOverlay {
  private buttons = new Map<string, HTMLButtonElement>();
  public showStars = true;
  public showPlanets = true;

  constructor(
    private engine: SpaceEngine,
    private container: HTMLElement,
    private select: (type: SelectedObjectType, id: string) => void
  ) {}

  private buttonFor(label: Label) {
    const { type, id, name, meta, colour } = label;
    const key = type + ':' + id;
    let button = this.buttons.get(key);
    if (!button) {
      button = document.createElement('button');
      button.type = 'button';
      button.className = type === 'deepSpace' ? 'star-label landmark' : `${type}-label`;
      button.dataset.id = id;
      button.title = `Inspect ${name}`;
      if (colour) button.style.setProperty('--planet-colour', colour);
      if (type === 'planet') {
        const leader = document.createElement('span');
        leader.className = 'planet-leader';
        leader.ariaHidden = 'true';
        button.append(leader);
      }
      const title = document.createElement('span');
      title.textContent = name;
      title.className = type === 'constellation' ? 'constellation-title' : 'label-name';
      button.append(title);
      if (meta) {
        const details = document.createElement('small');
        details.className = 'label-meta';
        button.append(details);
      }
      button.addEventListener('click', () => this.select(type, id));
      this.container.append(button);
      this.buttons.set(key, button);
    }
    if (meta && button.lastElementChild!.textContent !== meta) button.lastElementChild!.textContent = meta;
    return button;
  }

  public updateLabels() {
    const { camera, starRenderer, solSystemRenderer, constellationRenderer, focusedPlanetId } = this.engine;
    const width = this.container.clientWidth, height = this.container.clientHeight;
    const project = (position: Vector3, size?: number) => projectAnchor(camera, position, width, height, size);
    const local = solSystemRenderer.group.visible && this.engine.cameraRadius < 0.005;
    const occupied: Rect[] = [];
    const bounds = { left: 8, right: width - 8, top: 8, bottom: height - 8 };
    for (const panel of document.querySelectorAll(
      '#plane-guides text, .top-controls, details[open] > .nav-controls, details[open] > .orientation-body, .search-results, .planet-nav, .spectral-filter-bar, .detail-modal, .sky-credit'
    )) {
      const rect = panel.getBoundingClientRect();
      if (rect.width && rect.height) occupied.push(rect);
    }

    const labels: Label[] = [];
    const reserve = ({ x, y, radius }: Anchor) => {
      const r = Math.max(2, radius);
      occupied.push({ left: x - r, top: y - r, right: x + r, bottom: y + r });
    };
    if (local) {
      const position = new Vector3();
      const panels = occupied.slice();
      const sun = project(position, starRenderer.visibleSunRadius);
      const discs: Disc[] = sun ? [sun] : [];
      const planets: (Label & { anchor: Disc })[] = [];
      for (const [id, { mesh, data, rings }] of solSystemRenderer.planetsMap) {
        if (!mesh.visible) continue;
        const body = project(mesh.getWorldPosition(position), mesh.userData.displayRadius);
        if (!body) continue;
        discs.push(body);
        // Reserve the ring silhouette for text without treating it as opaque.
        const anchor = rings ? { ...body, radius: body.radius * rings.geometry.parameters.outerRadius } : body;
        reserve(anchor);
        if (!this.showPlanets || (focusedPlanetId === id && anchor.radius > 40)) continue;
        planets.push({
          type: 'planet', id, anchor, name: data.name, colour: data.color, priority: -20,
          meta: `${(position.length() / LY_PER_AU).toFixed(2)} AU from Sun`
        });
      }
      for (const planet of planets) {
        if (!obscured(planet.anchor, discs, panels)) labels.push(planet);
      }
    }

    let outline: Set<string> | undefined;
    if (constellationRenderer.group.visible) {
      for (const line of constellationRenderer.group.children) {
        const { constellationData: data, centroid } = line.userData;
        const anchor = project(centroid);
        if (!anchor) continue;
        const selected = data.id === this.engine.focusedConstellationId;
        if (selected) outline = new Set(data.lines.flat());
        labels.push({ type: 'constellation', id: data.id, name: data.name, anchor, priority: selected ? -18 : -10 });
      }
    }
    const stars: Label[] = [];
    for (const [id, { visible, data, position }] of starRenderer.starsMap) {
      const sol = id === 'sol';
      if (!visible || (!sol && (!this.showStars || local))) continue;
      const anchor = project(position, sol ? starRenderer.visibleSunRadius : 0);
      if (!anchor) continue;
      if (sol && !this.showStars) reserve(anchor);
      if (!this.showStars) continue;
      const distance = Math.hypot(anchor.x - width / 2, anchor.y - height / 2);
      stars.push({
        type: 'star', id, name: data.name, anchor,
        priority: sol ? -30 : data.mag * 2 + 5 * distance / width + (outline && !outline.has(id) ? 20 : 0),
        meta: sol ? 'Solar System' : `${data.mag} mag · ${data.dist.toLocaleString()} ly`
      });
    }
    // At Galactic scales the solar neighbourhood fits under a single marker.
    // Keep Sol (or the brightest visible star) at each distinct location.
    const distinct: Anchor[] = [];
    for (const star of stars.sort((a, b) => a.priority - b.priority)) {
      const { x, y } = star.anchor;
      if (distinct.some(a => (a.x - x) ** 2 + (a.y - y) ** 2 < 20 ** 2)) continue;
      distinct.push(star.anchor);
      reserve(star.anchor);
      labels.push(star);
      if (distinct.length === 32) break;
    }
    if (this.showStars && this.engine.viewMode === 'linear' && camera.position.length() > 12000) {
      for (const id of ['milky_way_core', 'lmc', 'smc']) {
        const node = this.engine.deepSpaceRenderer.objectsMap.get(id);
        if (!node?.mesh.visible) continue;
        const { data, position } = node;
        const anchor = project(position, (data.galaxy?.physicalDiameterLy ?? 0) / 2);
        if (!anchor || anchor.radius > height * 0.25) continue;
        const centre = id === 'milky_way_core';
        // Leave the bright bulge clear even when the nucleus is subpixel.
        if (centre) anchor.radius = Math.min(46, height * 0.06);
        reserve(anchor);
        labels.push({
          type: 'deepSpace', id, anchor, priority: centre ? -29 : -28,
          name: centre ? 'Galactic centre' : data.name.split(' (')[0],
          meta: centre ? 'Sagittarius A*' : `${data.dist.toLocaleString()} ly from Sol`
        });
      }
    }
    labels.sort((a, b) => a.priority - b.priority);
    const active = new Set<HTMLButtonElement>();
    const candidates = labels.map(label => {
      const button = this.buttonFor(label);
      if (button.hidden) button.hidden = false;
      return { label, button };
    });
    this.container.classList.toggle('viewing-outline', !!outline);
    const measured = candidates.map(({ label, button }) => ({
      label, button, w: button.offsetWidth, h: button.offsetHeight
    }));
    for (const { label, button, w, h } of measured) {
      if (active.size >= (outline ? width < 700 ? 5 : 9 : 15)) break;
      const rect = placeLabel(label.anchor, w, h, bounds, occupied);
      if (!rect) continue;
      occupied.push(rect);
      active.add(button);
      button.style.transform = `translate3d(${rect.left}px, ${rect.top}px, 0)`;
      if (label.type === 'planet') {
        const line = button.querySelector<HTMLElement>('.planet-leader')!;
        const leader = planetLeader(label.anchor, rect);
        line.style.width = `${leader.length}px`;
        line.style.transform = `translate(${leader.x}px, ${leader.y}px) rotate(${leader.angle}rad)`;
      }
    }
    for (const button of this.buttons.values()) {
      if (!active.has(button) && !button.hidden) button.hidden = true;
    }
  }
}
