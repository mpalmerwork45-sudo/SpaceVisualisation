import * as THREE from 'three';
import { PlaneAlignment } from './StarRenderer';
import { galacticFrameQuaternion, ViewMode } from '../utils/coordinates';
import { LocalDustVolume, localDustUniforms } from './LocalDustVolume';
import { createGalacticArmTexture } from './GalacticArms';
import { GALACTIC_CENTRE_KPC, GALACTIC_SKY_FRAGMENT_SHADER, LY_PER_KPC } from './GalacticSkyModel';

export type MilkyWayMode = 'render' | 'photo';

/**
 * Live volumetric sky. The expensive integration runs into a linear HDR buffer
 * at half resolution in motion, then refines a still view in strips. Only
 * complete views are ever presented. No photographic input is used.
 */
export class MilkyWayBackground {
  public mesh: THREE.Mesh;
  private texture: THREE.Texture;
  private material: THREE.MeshBasicMaterial;
  private disposed = false;
  public mode: MilkyWayMode = 'render';
  private proceduralMaterial: THREE.ShaderMaterial;
  private integrationMaterial: THREE.ShaderMaterial;
  private integrationScene = new THREE.Scene();
  private integrationMesh: THREE.Mesh;
  private radiance = new THREE.WebGLRenderTarget(1, 1, {
    type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false
  });
  private refined = this.radiance.clone();
  private refinedRows = 0;
  private stableSeconds = 0;
  private drawingSize = new THREE.Vector2();
  private inverseFrame = new THREE.Quaternion();
  private viewRotation = new THREE.Matrix3();
  private lastRotation = new THREE.Matrix3();
  private lastProjection = new THREE.Matrix4();
  private lastObserver = new THREE.Vector3(Infinity, Infinity, Infinity);
  private dirty = true;
  private textureLoading?: Promise<void>;
  private photoLoaded = false;

  private readonly armTexture = createGalacticArmTexture(GALACTIC_CENTRE_KPC);
  private surveyReady = false;
  private planeReady = false;
  private structureReady = false;

  constructor(localDust?: LocalDustVolume) {
    this.texture = new THREE.Texture();
    this.configureTexture(this.texture);

    const geometry = new THREE.SphereGeometry(9000, 96, 64);
    // ESO's panorama has increasing Galactic longitude to the left.
    const uv = geometry.getAttribute('uv');
    for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
    this.material = new THREE.MeshBasicMaterial({
      map: this.texture,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      transparent: false,
      toneMapped: true
    });

    this.integrationMaterial = new THREE.ShaderMaterial({
      vertexShader: `
        varying vec3 vDirection;
        void main() {
          vDirection = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: GALACTIC_SKY_FRAGMENT_SHADER,
      uniforms: {
        uObserver: { value: new THREE.Vector3() }, uGalacticArms: { value: this.armTexture },
        ...(localDust?.uniforms ?? localDustUniforms())
      },
      side: THREE.BackSide, depthWrite: false, depthTest: false, toneMapped: false
    });
    this.integrationMesh = new THREE.Mesh(geometry, this.integrationMaterial);
    this.integrationMesh.frustumCulled = false;
    this.integrationScene.add(this.integrationMesh);
    this.proceduralMaterial = new THREE.ShaderMaterial({
      vertexShader: `void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
      fragmentShader: `
        uniform sampler2D uRadiance;
        uniform vec2 uViewport;
        uniform float uEyeAdapted;
        void main() {
          vec3 light = texture2D(uRadiance, gl_FragCoord.xy / uViewport).rgb;
          float luminance = dot(light, vec3(0.2126, 0.7152, 0.0722));
          // Compress the large range from diffuse outer arms to the bulge.
          // Enhanced exposure lifts faint light without clipping the centre.
          float gain = 0.15 + 0.37 / (1.0 + luminance * 20.0);
          light = mix(light, vec3(luminance), 0.94 * uEyeAdapted);
          gl_FragColor = vec4(light * mix(gain, 0.045, uEyeAdapted), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
      uniforms: {
        uRadiance: { value: this.radiance.texture },
        uViewport: { value: new THREE.Vector2(1, 1) },
        uEyeAdapted: { value: 1 }
      },
      side: THREE.BackSide, depthWrite: false, depthTest: false, toneMapped: true
    });
    this.mesh = new THREE.Mesh(geometry, this.proceduralMaterial);
    // Draw the diffuse sky behind catalogue stars and planets.
    this.mesh.renderOrder = -10;
    this.setPlaneAlignment('ecliptic');
  }

  public async setMode(mode: MilkyWayMode): Promise<void> {
    this.mode = mode;
    if (mode === 'photo' && !this.photoLoaded) {
      this.textureLoading ??= this.loadObservationalTexture(
        `${import.meta.env.BASE_URL}textures/milky-way-eso0932a.jpg`
      ).catch(error => {
        this.textureLoading = undefined;
        this.mode = 'render';
        throw error;
      });
      await this.textureLoading;
    }
    if (!this.disposed) this.mesh.material = this.mode === 'photo' ? this.material : this.proceduralMaterial;
  }

  public setObservationMode(mode: 'darkAdaptedEye' | 'enhancedOptical') {
    this.proceduralMaterial.uniforms.uEyeAdapted.value = mode === 'darkAdaptedEye' ? 1 : 0;
    this.material.color.setScalar(mode === 'darkAdaptedEye' ? 0.22 : 1);
  }

  /** Restored render targets contain no pixels, even when the view is unchanged. */
  public invalidate() { this.dirty = true; }

  /** Physical navigation moves through the Galaxy. Nonphysical distance maps
   * deliberately retain Sol's sky; their compressed positions are not kpc. */
  public update(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, viewMode: ViewMode, elapsedSeconds = 0) {
    if (this.disposed || this.mode !== 'render') return;
    renderer.getDrawingBufferSize(this.drawingSize);
    this.proceduralMaterial.uniforms.uViewport.value.copy(this.drawingSize);
    // Cap the cache on very high DPI displays. A preview and a finished
    // 1080p RGBA16F frame together occupy about 20 MiB.
    const { x, y } = this.drawingSize;
    const scale = Math.min(1, Math.sqrt(1920 * 1080 / Math.max(1, x * y)));
    const fullWidth = Math.max(1, Math.round(x * scale));
    const fullHeight = Math.max(1, Math.round(y * scale));
    const width = Math.ceil(fullWidth / 2), height = Math.ceil(fullHeight / 2);
    if (fullWidth !== this.refined.width || fullHeight !== this.refined.height) {
      this.refined.setSize(fullWidth, fullHeight);
      this.radiance.setSize(width, height);
      this.dirty = true;
    }
    const observer = this.integrationMaterial.uniforms.uObserver.value as THREE.Vector3;
    observer.copy(camera.position).applyQuaternion(this.inverseFrame).divideScalar(LY_PER_KPC);
    // The local integral already uses Sol's sightlines inside 0.1 pc.
    // Ignore only Solar System displacements (< 206 AU) so following a
    // planet through time can finish the high-resolution sky.
    if (viewMode !== 'linear' || observer.lengthSq() < 1e-12) observer.set(0, 0, 0);
    camera.updateMatrixWorld();
    this.viewRotation.setFromMatrix4(camera.matrixWorld);
    const ready = this.integrationMaterial.uniforms.uSurveyReady.value as boolean;
    const planeReady = this.integrationMaterial.uniforms.uPlaneReady.value as boolean;
    const structureReady = this.integrationMaterial.uniforms.uStructureReady.value as boolean;
    const unchanged = !this.dirty && this.surveyReady === ready && this.planeReady === planeReady &&
      this.structureReady === structureReady && this.lastRotation.equals(this.viewRotation) &&
      this.lastProjection.equals(camera.projectionMatrix) && this.lastObserver.equals(observer);
    if (unchanged) {
      if (this.refinedRows === fullHeight || elapsedSeconds <= 0) return;
      // Do not stall a drag or a short pause between wheel events. Only start
      // work after several stationary frames, even on software renderers.
      this.stableSeconds += Math.min(0.08, elapsedSeconds);
      if (this.stableSeconds < 0.24) return;
      const rows = Math.min(Math.ceil(fullHeight / 8), fullHeight - this.refinedRows);
      this.refined.scissor.set(0, this.refinedRows, fullWidth, rows);
      this.refined.scissorTest = true;
      this.integrate(renderer, camera, this.refined);
      this.refinedRows += rows;
      if (this.refinedRows === fullHeight) this.proceduralMaterial.uniforms.uRadiance.value = this.refined.texture;
      return;
    }

    this.integrate(renderer, camera, this.radiance);
    this.proceduralMaterial.uniforms.uRadiance.value = this.radiance.texture;
    this.refinedRows = 0;
    this.stableSeconds = 0;
    this.surveyReady = ready;
    this.planeReady = planeReady;
    this.structureReady = structureReady;
    this.lastRotation.copy(this.viewRotation);
    this.lastProjection.copy(camera.projectionMatrix);
    this.lastObserver.copy(observer);
    this.dirty = false;
  }

  private integrate(renderer: THREE.WebGLRenderer, camera: THREE.Camera, target: THREE.WebGLRenderTarget) {
    this.integrationMesh.position.copy(camera.position);
    const previousTarget = renderer.getRenderTarget();
    const previousAutoClear = renderer.autoClear;
    try {
      renderer.autoClear = true;
      renderer.setRenderTarget(target);
      renderer.render(this.integrationScene, camera);
    } finally {
      renderer.setRenderTarget(previousTarget);
      renderer.autoClear = previousAutoClear;
    }
  }

  /**
   * Installs an observational reference for photo mode. This class owns the
   * resulting GPU texture; the procedural material remains independent.
   */
  public setTexture(texture: THREE.Texture) {
    if (this.disposed) {
      texture.dispose();
      return;
    }
    if (texture === this.texture) return;
    this.texture.dispose();
    this.texture = texture;
    this.configureTexture(texture);
    this.material.map = texture;
    this.material.needsUpdate = true;
    this.photoLoaded = true;
  }

  /** Load a Galactic equirectangular panorama (centre at u=.5, north at top). */
  public loadObservationalTexture(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
      new THREE.TextureLoader().load(
        url,
        texture => {
          this.setTexture(texture);
          resolve();
        },
        undefined,
        reject
      );
    });
  }

  public dispose() {
    this.disposed = true;
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.proceduralMaterial.dispose();
    this.integrationMaterial.dispose();
    this.radiance.dispose();
    this.refined.dispose();
    this.armTexture.dispose();
    this.texture.dispose();
  }

  public setPlaneAlignment(alignment: PlaneAlignment) {
    // Both sky sources use the same local Galactic frame.
    this.mesh.quaternion.copy(galacticFrameQuaternion(alignment));
    this.integrationMesh.quaternion.copy(this.mesh.quaternion);
    this.inverseFrame.copy(this.mesh.quaternion).invert();
    this.dirty = true;
  }


  private configureTexture(texture: THREE.Texture) {
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.ClampToEdgeWrapping;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.needsUpdate = true;
  }
}
