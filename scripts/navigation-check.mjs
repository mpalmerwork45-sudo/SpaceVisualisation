/** Native pointer and keyboard checks with rendering paused between poses. */
export async function checkNavigation(page) {
  async function drag(x, y, dx, dy, button = 'right') {
    await page.mouse.move(x, y);
    await page.mouse.down({ button });
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up({ button });
  }
  const button = selector => page.locator(selector).click({ timeout: 5000 });
  const mode = name => button(`[data-navigation="${name}"]`);

  await page.evaluate(() => {
    click('btn-view-sol');
    navigate('galactic');
    snap();
    window.rightMenu = null;
    document.addEventListener('contextmenu', event => { rightMenu = event.defaultPrevented; }, { once: true });
    window.pose = () => ({
      direction: engine.camera.getWorldDirection(new THREE.Vector3()),
      position: engine.camera.position.clone(),
      radius: engine.cameraRadius,
      fov: engine.camera.fov,
      right: new THREE.Vector3(1, 0, 0).applyQuaternion(engine.camera.quaternion)
    });
    window.initial = pose();
  });
  await drag(100, 300, 120, 0);
  await page.evaluate(() => {
    snap();
    const after = pose();
    check(rightMenu === true, 'right drag handles the scene context menu');
    check(after.position.distanceTo(initial.position) > .00001 && after.radius === initial.radius,
      'right drag orbits the focus at a fixed radius by default');
    check(after.direction.z < -.1 && Math.abs(after.direction.y) < 1e-10 && Math.abs(after.right.y) < 1e-10,
      'Galactic drag changes azimuth alone and keeps north up');
    check(!engine.lookingAway && !engine.isDragging, 'right button release stays in altitude and azimuth');
    window.galactic = after;
  });
  await page.keyboard.press('q');
  await page.evaluate(() => {
    check(engine.targetCameraRoll === 0 && document.getElementById('btn-roll-cw').disabled,
      'roll shortcuts and buttons are disabled when level');
  });
  await mode('ecliptic');
  await page.evaluate(() => {
    const rotation = coords.frameRotation('galactic', 'ecliptic');
    const current = pose();
    check(current.direction.distanceTo(galactic.direction.applyQuaternion(rotation)) < 1e-9 &&
      current.position.distanceTo(galactic.position.applyQuaternion(rotation)) < 1e-10 &&
      Math.abs(current.right.y) < 1e-10, 'Ecliptic relabels the same sightline and levels the Solar System plane');
    window.ecliptic = current;
  });
  await drag(100, 300, 0, 80);
  await page.evaluate(() => {
    snap();
    const current = pose();
    const az = v => Math.atan2(-v.z, v.x);
    check(current.direction.y > ecliptic.direction.y && Math.abs(az(current.direction) - az(ecliptic.direction)) < 1e-10,
      'vertical Ecliptic drag changes altitude alone');
    window.beforeFree = current;
  });
  await mode('free');
  await drag(100, 300, 70, 30);
  await page.keyboard.press('e');
  await page.evaluate(() => {
    snap();
    const current = pose();
    check(engine.lookingAway && current.direction.angleTo(beforeFree.direction) > .05 &&
      current.position.distanceTo(beforeFree.position) < 1e-12 && Math.abs(current.right.y) > .01,
      'Free turns on the spot and accepts roll');
    window.freeDirection = current.direction;
  });
  await mode('ecliptic');
  await page.evaluate(() => {
    const current = pose();
    check(Math.abs(current.right.y) < 1e-10 && current.direction.distanceTo(freeDirection) < 1e-9,
      'leaving Free for the same reference levels without losing direction');
  });
  await button('#btn-return-focus');
  await page.evaluate(() => {
    check(pose().direction.distanceTo(beforeFree.direction) < 1e-10 && !engine.lookingAway,
      'Return to focus restores the orbit after a free turn');
    navigate('galactic');
    click('btn-view-sol');
    snap();
  });

  // Pick a real, visible label. Its location depends on orbital date.
  const label = page.locator('.planet-label:visible').first();
  const box = await label.boundingBox();
  if (!box) throw new Error('No planet label visible over the Solar System');
  await drag(Math.round(box.x + 8), Math.round(box.y + 8), 55, 15, 'left');
  await page.evaluate(() => {
    check(engine.cameraTheta !== Math.PI && document.getElementById('detail-modal').classList.contains('hidden'),
      'dragging a label moves the sky without selecting the object');
  });
  await label.click({ timeout: 5000 });
  await page.evaluate(() => {
    check(engine.focusedPlanetId && !document.getElementById('detail-modal').classList.contains('hidden'),
      'a click still inspects a planet after dragging');
  });
  await button('#btn-close-modal');
  await button('#navigation-options > summary');
  await button('#btn-top-e-pole');
  await page.evaluate(() => {
    snap();
    check(engine.navigationMode === 'ecliptic' && pose().direction.y < -.999999 &&
      document.getElementById('axis-telemetry-readout').textContent.includes('-90'),
      'Ecliptic top view is reachable and reports the polar direction');
    document.getElementById('navigation-options').open = false;
    click('btn-mode-real');
    engine.focusSkyDirection(new THREE.Vector3(1, 0, 0), .1);
    snap();
    window.sky = pose();
  });
  await drag(100, 300, 90, 0);
  await page.evaluate(() => {
    const after = pose();
    const angle = after.direction.angleTo(sky.direction);
    check(after.position.lengthSq() === 0 && after.fov === sky.fov && angle > .0001 && angle < .001,
      'sky drag scales to sub-degree fields and keeps the observer at Sol');
    navigate('galactic');
    click('btn-view-sol');
    snap();
  });

  await page.keyboard.press('/');
  await page.keyboard.type('Orion');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await page.evaluate(() => {
    check(document.querySelector('#modal-content h2').textContent.includes('Orion Nebula'),
      'the keyboard can select a lower-ranked search result');
    check(document.activeElement.id !== 'search-input' && document.getElementById('search-input').ariaExpanded === 'false',
      'Enter releases camera shortcuts and dismisses search suggestions');
    window.beforeArrow = engine.targetCameraTheta;
  });
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    check(beforeArrow !== engine.targetCameraTheta && document.getElementById('detail-modal').classList.contains('hidden'),
      'Arrow keys resume navigation after search and Escape closes the details');
    engine.setSpectralFilter('G');
    click('btn-mode-real');
    search('Orion'); snap();
    check(engine.spectralFilter === 'ALL' && engine.constellationRenderer.group.visible &&
      document.querySelector('#chk-constellations').checked && document.querySelector('.constellation-label[data-id="orion"]:not([hidden])'),
      'searching for a constellation reveals its outline and synchronizes the filter');
    const size = engine.constellationRenderer.group.children.length;
    engine.setSpectralFilter('BD'); snap();
    check(size > 0 && engine.constellationRenderer.group.children.length === 0 &&
      !document.querySelector('.constellation-label:not([hidden])'), 'filtered line endpoints leave no orphan names');
    engine.setSpectralFilter('ALL');
    click('chk-constellations');
    click('btn-close-modal');
    click('btn-view-sol');
    snap();
    const earth = engine.resolveSelection('planet', 'earth');
    engine.onHoverObject(earth, { x: innerWidth - 4, y: innerHeight - 2 });
    const tip = document.getElementById('tooltip').getBoundingClientRect();
    check(tip.width > 0 && tip.right <= innerWidth && tip.bottom <= innerHeight, 'edge hovers keep object facts visible');
    engine.onHoverObject(null, { x: 0, y: 0 });
  });
}

