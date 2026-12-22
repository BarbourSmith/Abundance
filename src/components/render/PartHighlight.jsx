import React, { useEffect, useMemo, useSyncExternalStore } from "react";
import { useThree } from "@react-three/fiber";
import { BufferAttribute, BufferGeometry } from "three";
import { currentHighlight, onHighlightChange } from "../../js/partHighlight.js";
import {
  disposeMerged,
  entryMaterial,
  mergeDisplayMeshes,
} from "../../js/mergedDisplayGeometry.js";
import { matcapFor } from "../../js/matcaps.js";

// After everything else. three.js draws solid objects before see-through
// ones whatever their order, so all of this is marked as see-through.
const VEIL_ORDER = 1000;
const PART_ORDER = 1001;

const ignoreRays = () => null;

/** One triangle that covers the whole view. */
const veilGeometry = new BufferGeometry();
veilGeometry.setAttribute(
  "position",
  new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
);
const veilVertexShader =
  "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }";
// The view's background colour (see ThreeContext)
const veilFragmentShader =
  "uniform float opacity; void main() { gl_FragColor = vec4(vec3(0.961), opacity); }";

/** Lets what is drawn next cover everything before it, near or far. */
const forgetDepth = (gl) => {
  gl.state.buffers.depth.setMask(true);
  gl.clearDepth();
};

/**
 * The part pointed at in a list, over the faded model, so that one inside
 * the model shows too.
 */
export default function PartHighlight() {
  const highlight = useSyncExternalStore(onHighlightChange, currentHighlight);
  const { invalidate } = useThree();

  const merged = useMemo(() => {
    if (!highlight) return null;
    // Glass and keep outs are drawn solid here, or they would hardly show
    const solid = highlight.meshes.map((entry) =>
      ["glass", "keepout"].includes(entryMaterial(entry))
        ? { ...entry, material: "default" }
        : entry,
    );
    return mergeDisplayMeshes(solid);
  }, [highlight]);

  useEffect(() => {
    invalidate();
    return () => {
      disposeMerged(merged);
      invalidate();
    };
  }, [merged, invalidate]);

  if (!merged) return null;
  const opacity = highlight.faint ? 0.5 : 1;
  return (
    <group name="partHighlight">
      <mesh
        geometry={veilGeometry}
        frustumCulled={false}
        renderOrder={VEIL_ORDER}
        raycast={ignoreRays}
        onAfterRender={forgetDepth}
      >
        <shaderMaterial
          key={String(highlight.alone)}
          transparent
          depthTest={false}
          depthWrite={false}
          vertexShader={veilVertexShader}
          fragmentShader={veilFragmentShader}
          uniforms={{ opacity: { value: highlight.alone ? 0.97 : 0.8 } }}
        />
      </mesh>
      {merged.bodies.map(({ material, geometry }) => (
        <mesh
          key={material}
          geometry={geometry}
          renderOrder={PART_ORDER}
          raycast={ignoreRays}
        >
          <meshMatcapMaterial
            vertexColors
            transparent
            opacity={opacity}
            matcap={matcapFor(material)}
            polygonOffset
            polygonOffsetFactor={2.0}
            polygonOffsetUnits={1.0}
          />
        </mesh>
      ))}
      {merged.lines && (
        <lineSegments
          geometry={merged.lines}
          renderOrder={PART_ORDER + 1}
          raycast={ignoreRays}
        >
          <lineBasicMaterial color="#3c5a6e" transparent opacity={opacity} />
        </lineSegments>
      )}
    </group>
  );
}
