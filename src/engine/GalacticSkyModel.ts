import { LOCAL_DUST_GLSL } from './LocalDustVolume';
import { RADIATIVE_TRANSFER_GLSL } from './RadiativeTransfer';

export const LY_PER_KPC = 3261.563777;
export const GALACTIC_CENTRE_KPC = 26700 / LY_PER_KPC;

/** Galactic directions: +X centre, +Y north, -Z l=90. Angular cloud extents
 * are approximate landmark envelopes, not surveyed dust measurements. */
export const GALACTIC_DUST_GLSL = /* glsl */ `
  float hash3(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }
  float noise3(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f*f*(3.0-2.0*f);
    return mix(mix(mix(hash3(i), hash3(i+vec3(1,0,0)), f.x),
                   mix(hash3(i+vec3(0,1,0)), hash3(i+vec3(1,1,0)), f.x), f.y),
               mix(mix(hash3(i+vec3(0,0,1)), hash3(i+vec3(1,0,1)), f.x),
                   mix(hash3(i+vec3(0,1,1)), hash3(i+vec3(1,1,1)), f.x), f.y), f.z);
  }
  float fbm(vec3 p) {
    float sum = 0.0, amplitude = 0.5;
    for (int i = 0; i < 5; i++) {
      sum += amplitude * noise3(p);
      p = p * 2.07 + vec3(13.1, 7.7, 19.3);
      amplitude *= 0.5;
    }
    return sum;
  }
  float cloud(vec2 lb, vec2 centre, vec2 extent) {
    float dl = mod(lb.x - centre.x + 180.0, 360.0) - 180.0;
    vec2 delta = vec2(dl, lb.y - centre.y) / extent;
    return exp(-0.5 * dot(delta, delta));
  }
  float foregroundDust(vec3 direction) {
    vec2 lb = degrees(vec2(atan(-direction.z, direction.x), asin(clamp(direction.y,-1.0,1.0))));
    // Great Rift chain, Ophiuchus and the southern Coalsack.
    float envelope = 1.3 * cloud(lb, vec2(75, 2), vec2(18, 4))
                   + 1.2 * cloud(lb, vec2(35, 3), vec2(18, 5))
                   + 1.8 * cloud(lb, vec2(5, 1), vec2(16, 3))
                   + 0.8 * cloud(lb, vec2(-7, 13), vec2(9, 6))
                   + 2.6 * cloud(lb, vec2(-57, -1), vec2(4, 3));
    // Structure belongs to absorbing dust, never to the smooth stellar light.
    float structure = fbm(direction * vec3(38.0, 70.0, 38.0) + 17.0);
    return envelope * (0.20 + 1.8 * smoothstep(0.32, 0.70, structure));
  }
`;

/** Shared absorbing disc for unresolved stars and diffuse stellar light.
 * Positions are heliocentric, in kpc. The returned value is visual optical
 * depth per kpc before the local survey replaces the covered distance. */
export const DISC_DUST_GLSL = /* glsl */ `
  uniform sampler2D uGalacticArms;
  const vec3 galacticCentre = vec3(${GALACTIC_CENTRE_KPC}, 0.0, 0.0);
  float discEnvelope(float r) {
    return smoothstep(1.7, 3.9, r) * (1.0 - smoothstep(14.0, 18.0, r));
  }
  float armClouds(vec2 disc, float height) {
    return noise3(vec3(disc * 6.4 + 47.2, 4.1 * height));
  }
  float discDust(vec3 p, float radius, float solarDistance, vec4 arms, float outer, float clouds) {
    float knots = noise3(p * vec3(2.3,11.0,2.3) + 31.0);
    float density = exp(-radius / 4.5) * (0.55 + arms.r * 0.65) * (0.35 + knots * 1.5);
    float fade = 1.0 - smoothstep(0.5, 0.85, abs(p.y));
    float lane = arms.b * mix(1.0, 0.08 + 2.2 * smoothstep(0.28, 0.71, clouds), fade);
    // Convert the modelled face-on dust column to an exponential layer.
    density += smoothstep(dustFar, 2.0, solarDistance) * outer * exp(-radius / 8.0)
             * (1.5 * lane) / 0.13;
    return 1.8 * density * exp(-abs(p.y) / 0.065);
  }
`;

export const GALACTIC_SKY_FRAGMENT_SHADER = /* glsl */ `
  varying vec3 vDirection;
  uniform vec3 uObserver;
  ${GALACTIC_DUST_GLSL}
  ${LOCAL_DUST_GLSL}
  ${DISC_DUST_GLSL}
  ${RADIATIVE_TRANSFER_GLSL}
  void main() {
    vec3 ray = normalize(vDirection);
    float rayWidth = max(length(dFdx(ray)), length(dFdy(ray)));
    vec3 colour = vec3(0.0), transmission = vec3(1.0);
    vec3 centre = galacticCentre;
    vec3 offset = uObserver - centre;
    float b = dot(offset, ray);
    vec3 closest = offset - b * ray;
    float discriminant = 400.0 - dot(closest, closest);
    if (discriminant <= 0.0) { gl_FragColor = vec4(0,0,0,1); return; }
    float entry = max(0.0, -b - sqrt(discriminant));
    float exitDistance = -b + sqrt(discriminant);
    if (exitDistance <= entry) { gl_FragColor = vec4(0,0,0,1); return; }
    // Local extinction is a finite cloud complex around Sol, not a mask
    // attached to the camera. Its internal shapes/distances are illustrative.
    // Sample its angular structure once at each shell crossing, not at every
    // integration step. The near and far faces can obscure different regions.
    float solarMid = -dot(uObserver, ray);
    vec3 solarClosest = uObserver + ray * solarMid;
    float halfChord = sqrt(max(0.55*0.55-dot(solarClosest,solarClosest), 0.0));
    vec3 nearPoint = uObserver + ray * (solarMid-halfChord);
    vec3 farPoint = uObserver + ray * (solarMid+halfChord);
    float nearDust = 0.0, farDust = 0.0;
    if (!uSurveyReady) {
      nearDust = foregroundDust(length(nearPoint) > 0.001 ? normalize(nearPoint) : ray);
      farDust = foregroundDust(length(farPoint) > 0.001 ? normalize(farPoint) : ray);
    }
    vec4 survey = surveyChord(uObserver,ray,exitDistance);
    // An exact radial integral is available at Sol; crossfade smoothly over
    // the first parsec to the physical off-axis quadrature.
    float offSunWeight = smoothstep(0.0001,0.001,length(uObserver));
    vec2 solarUV = dustUV(ray);
    float structure = dustStructure(solarUV, rayWidth);
    vec2 lastSurvey = vec2(0.0);
    // From above/below the disc, uniform long-path steps can jump over its
    // thin dust layer, drawing false concentric rings. Spend 64 of 96 samples
    // within +/-1.5 kpc of the midplane and 16 on each outer segment.
    bool samplePlane = abs(offset.y) > 1.5 && abs(ray.y) > 0.12;
    float planeA = (-1.5-offset.y) / (abs(ray.y) > 0.0001 ? ray.y : 0.0001);
    float planeB = ( 1.5-offset.y) / (abs(ray.y) > 0.0001 ? ray.y : 0.0001);
    float planeEntry = clamp(min(planeA,planeB),entry,exitDistance);
    float planeExit = clamp(max(planeA,planeB),entry,exitDistance);
    float previous = entry;
    for (int i = 0; i < 96; i++) {
      float t = (float(i) + 1.0) / 96.0;
      float farDistance = mix(entry, exitDistance, t*t);
      if (samplePlane) {
        float index = float(i)+1.0;
        farDistance = index <= 16.0 ? mix(entry,planeEntry,index/16.0)
          : index <= 80.0 ? mix(planeEntry,planeExit,(index-16.0)/64.0)
          : mix(planeExit,exitDistance,(index-80.0)/16.0);
      }
      float stepSize = farDistance - previous;
      float distance = previous + stepSize * 0.5;
      vec3 p = uObserver + ray * distance;
      vec2 disc = vec2(centre.x - p.x, -p.z);
      float radius = length(disc), height = p.y;
      vec4 arms = texture2D(uGalacticArms, disc / 40.0 + 0.5);
      float radial = exp(-radius / 2.6) * (1.0-smoothstep(14.0,19.0,radius));
      float thinDisc = radial * exp(-abs(height) / 0.28);
      float thickDisc = radial * exp(-abs(height) / 0.85);
      vec2 bar = mat2(0.891, -0.454, 0.454, 0.891) * disc;
      float bulgeRadius = length(vec3(bar.x / 1.75, height / 0.62, bar.y / 0.75));
      // Taper the outer bar: a long exponential tail washes the whole sky in
      // warm light and overwhelms the stellar disc in an external view.
      float bulge = exp(-pow(bulgeRadius,1.5));
      float solarDistance = length(p);
      // Young stars populate spiral associations throughout the disc,
      // including the Local arm where the extinction comes from the survey.
      float outer = discEnvelope(radius);
      float starFormingDisc = outer * exp(-radius / 4.8);
      // Resolve nested stellar associations and broken absorbing lanes inside
      // the larger arm envelopes. The texture coordinates are physical kpc.
      float young = arms.g;
      float gas = arms.a;
      float complexDensity = 0.0;
      if (abs(height) < 0.85 && outer > 0.0) {
        complexDensity = armClouds(disc, height);
        vec2 tilted = mat2(0.8,-0.6,0.6,0.8) * disc;
        float grain = noise3(vec3(tilted * 19.8 + 25.2, 10.4 * height));
        float association = 0.52 * complexDensity + 0.48 * grain;
        float fade = 1.0 - smoothstep(0.5, 0.85, abs(height));
        young *= mix(1.0, 0.38 + 1.5 * association * association + 0.46 * grain, fade);
        gas *= mix(1.0, 0.09 + 3.5 * smoothstep(0.5, 0.78, association), fade);
      }
      vec3 emissivity = vec3(1.0, 0.82, 0.60) * (bulge * 2.15 + thickDisc * 0.13)
                      + vec3(0.83, 0.87, 1.0) * thinDisc * (0.75 + arms.r * 0.65)
                      + vec3(1.0, 0.86, 0.69) * starFormingDisc * 0.42 * exp(-abs(height) / 0.31)
                      + vec3(0.47, 0.72, 1.0) * starFormingDisc * (8.2 * young) * exp(-abs(height) / 0.14)
                      + vec3(1.0, 0.15, 0.29) * starFormingDisc * (15.0 * gas) * exp(-abs(height) / 0.074);
      float dust = discDust(p, radius, solarDistance, arms, outer, complexDensity);
      if (!uSurveyReady && solarDistance > 0.1 && solarDistance < 1.4) {
        dust += 1.8 * mix(nearDust, farDust, smoothstep(solarMid-0.05,solarMid+0.05,distance))
              * exp(-pow((solarDistance-0.55)/0.22,2.0)) * 1.8;
      }
      vec2 measured = vec2(0.0);
      if (uSurveyReady) {
        if (offSunWeight < 1.0 && previous < dustFar && farDistance > dustNear) {
          vec2 total = vec2(solarDustColumn(solarUV,farDistance)*structure,coveredDistance(farDistance));
          measured = max(vec2(0.0),total-lastSurvey);
          lastSurvey = total;
        }
        if (offSunWeight > 0.0 && previous < survey.y && farDistance > survey.x) {
          measured = mix(measured, offSunDust(uObserver,ray,survey,previous,farDistance), offSunWeight);
        }
      }
      previous = farDistance;
      // Survey density is already calibrated as visual optical depth/kpc.
      float tauV = measured.x + dust*max(0.0,stepSize-measured.y);
      vec3 tau = vec3(0.76, 1.0, 1.38) * tauV;
      vec3 attenuation = exp(-tau);
      colour += transmission * emissivity * stepSize * emissionIntegral(tau);
      transmission *= attenuation;
    }
    // Linear HDR radiance: observation response and tone mapping happen once,
    // at presentation, rather than baking exposure into the integration.
    gl_FragColor = vec4(colour, 1.0);
  }
`;
