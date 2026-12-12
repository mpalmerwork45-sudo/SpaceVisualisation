/** Exercise the visible controls against the actual scene and its labels. */
export async function checkUIControls(page) {
  const press = selector => page.locator(selector).click({ timeout: 5000 });
  await page.evaluate(() => {
    navigate('galactic');
    click('btn-view-sol');
    engine.setSimulationDate(new Date('2025-04-20T00:00:00Z'));
    snap();
  });
  await press('#orientation-options > summary');
  await press('.guide-toggle .slider');
  await press('#orientation-options > summary');
  await page.evaluate(() => {
    const byId = id => document.getElementById(id);
    const deltaY = plane => {
      const path = document.querySelector(`#plane-guides [data-plane="${plane}"] path`);
      check(path.getTotalLength() > 0 && path.getClientRects().length > 0, `${plane} horizon is visible`);
      return Math.abs(path.getPointAtLength(0).y - path.getPointAtLength(path.getTotalLength()).y);
    };
    snap();
    check(deltaY('galactic') < .1 && deltaY('ecliptic') > 100, 'horizons show the tilt of the Solar System');
    navigate('ecliptic'); snap();
    check(deltaY('ecliptic') < .1 && deltaY('galactic') > 100, 'Ecliptic levels the correct horizon');
    click('chk-plane-guides');
    check(!byId('plane-guides').getClientRects().length, 'horizons can be hidden');
    navigate('galactic'); snap();

    const sol = () => document.querySelector('.star-label[data-id="sol"]:not([hidden])');
    const planets = () => document.querySelector('.planet-label:not([hidden])');
    check(sol() && planets() && !byId('planet-nav').hidden, 'Sol and planetary navigation are present together');
    click('chk-planet-labels'); snap();
    check(sol() && !planets(), 'planet names switch off independently');
    click('chk-star-labels'); click('chk-planet-labels'); snap();
    check(!sol() && planets(), 'the star switch leaves planet names available');
    click('chk-star-labels');
    click('chk-planet-orbits');
    const orbits = engine.solSystemRenderer.orbitLinesGroup;
    check(orbits.visible && orbits.children.length > 0, 'the orbit switch shows real lines');
    click('chk-planet-orbits');
    check(!orbits.visible, 'the orbit switch hides the lines');

    const grid = engine.gridRenderer;
    click('chk-grid');
    check(grid.gridMesh.visible && grid.axisLines.visible && !grid.ringsVisible, 'the grid has its own control');
    click('chk-rings'); click('chk-grid');
    check(!grid.gridMesh.visible && !grid.axisLines.visible && grid.ringsVisible, 'rings can be shown without axes');
    click('btn-mode-log'); snap();
    check(grid.group.visible && grid.ringsVisible && !grid.gridVisible &&
      byId('chk-rings').checked && byId('planet-nav').hidden && engine.cameraRadius > 100,
      'the logarithmic map frames local stars and honours layer choices');
    click('btn-mode-real'); snap();
    check(!grid.group.visible && !byId('chk-rings').checked && !byId('chk-grid').checked,
      'the sky hides all map geometry and switches');
    click('btn-mode-easy'); snap();
    check(grid.group.visible && grid.ringsVisible && !grid.gridVisible &&
      byId('chk-rings').checked && !byId('chk-grid').checked,
      'returning to a physical map restores the layers');
    click('btn-mode-real'); snap();
    check(byId('planet-nav').hidden && !byId('map-layers-note').hidden &&
      ['chk-planet-orbits','chk-planet-labels','chk-grid','chk-rings'].every(id => byId(id).disabled),
      'the angular sky identifies unavailable map layers');
    click('btn-exposure');
    check(engine.observationMode === 'enhancedOptical' && byId('btn-exposure').ariaPressed === 'true',
      'enhanced exposure updates the engine and the toggle');
  });

  // A 200 response with corrupt bytes exercises the decode failure and retry
  // without provoking an unrelated network error in the console.
  await page.route('**/milky-way-eso0932a.jpg', route =>
    route.fulfill({ contentType: 'image/jpeg', body: 'invalid' }), { times: 1 });
  await press('#navigation-options > summary');
  const source = async () => {
    await press('#btn-sky-source');
    await page.waitForFunction(() => !document.getElementById('btn-sky-source').disabled);
  };
  await source();
  await page.evaluate(() => {
    check(engine.milkyWay.mode === 'render' && engine.starField.points.visible &&
      document.getElementById('btn-sky-source').textContent.includes('Retry'),
      'a damaged panorama keeps the rendered sky available for retry');
  });
  await source();
  await page.evaluate(() => {
    check(engine.milkyWay.mode === 'photo' && !engine.starField.points.visible &&
      !document.getElementById('sky-credit').classList.contains('hidden') && document.getElementById('dust-controls').hidden,
      'the photo toggle loads the panorama, credits it and hides render-only layers');
  });
  await press('#btn-view-galaxy');
  await page.evaluate(() => {
    snap();
    const byId = id => document.getElementById(id);
    check(!byId('navigation-options').open && engine.milkyWay.mode === 'render' && engine.starField.points.visible &&
      byId('sky-credit').classList.contains('hidden') && !byId('dust-controls').hidden,
      'Whole Milky Way restores the 3D render and its controls');
    check(byId('planet-nav').hidden && byId('chk-planet-orbits').disabled && !byId('chk-grid').disabled,
      'the outer Galaxy still allows map controls');
    const names = [...document.querySelectorAll('.star-label:not([hidden])')].map(element => element.dataset.id);
    check(['sol', 'milky_way_core', 'lmc', 'smc'].every(id => names.includes(id)) && names.length === 4,
      'the whole disc labels the two Clouds, Sol and the nucleus without stacking local star names');
  });
  await press('.landmark[data-id="milky_way_core"]');
  await page.evaluate(() => {
    check(document.querySelector('#modal-content h2').textContent.includes('Sagittarius A*'),
      'the central landmark opens its actual catalogue entry');
    click('btn-close-modal'); click('btn-view-sol');
    engine.setSimulationDate(new Date());
    engine.setObservationMode('darkAdaptedEye'); snap();
    check(!document.getElementById('chk-planet-labels').disabled && !document.getElementById('chk-planet-orbits').disabled,
      'the planetary switches return with the Solar System');
  });
}
