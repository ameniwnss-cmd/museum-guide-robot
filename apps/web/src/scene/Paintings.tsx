import type { ThreeEvent } from "@react-three/fiber";
import { memo, useEffect, useMemo, useState } from "react";
import * as THREE from "three";
import { offset, type Size, type Vec3, wallFrame } from "./layout.ts";
import { glowTexture, missingImageTexture, placardTexture } from "./textures.ts";
import { artworkImage, dominantColor, type HungWork, hungWorks } from "./works.ts";

const GILT = { color: "#b98b45", metalness: 0.85, roughness: 0.32 };

export interface Canvas2D {
  readonly texture: THREE.Texture;
  readonly aspect: number;
}

export function useArtworkTextures(): ReadonlyMap<number, Canvas2D> {
  const [textures, setTextures] = useState<ReadonlyMap<number, Canvas2D>>(new Map());

  useEffect(() => {
    let cancelled = false;
    const loader = new THREE.TextureLoader();
    const keep = (artworkId: number, canvas: Canvas2D) => {
      if (!cancelled) setTextures((current) => new Map(current).set(artworkId, canvas));
    };
    for (const { artwork } of hungWorks) {
      loader.load(
        artworkImage(artwork.id),
        (texture) => {
          texture.colorSpace = THREE.SRGBColorSpace;
          texture.anisotropy = 8;
          const image = texture.image as HTMLImageElement;
          keep(artwork.id, { texture, aspect: image.width / image.height });
        },
        undefined,
        () => {
          const texture = missingImageTexture(artwork.title, dominantColor(artwork));
          keep(artwork.id, { texture, aspect: 1.28 });
        },
      );
    }
    return () => {
      cancelled = true;
    };
  }, []);

  return textures;
}

interface PaintingProps {
  glow: THREE.Texture;
  work: HungWork;
  canvas: Canvas2D;
  size: Size;
  active: boolean;
  onSelect: (exhibitId: string) => void;
}

function Painting({ glow, work, canvas, size, active, onSelect }: PaintingProps) {
  const { exhibit, artwork } = work;
  const { width, height } = size;
  const frame = wallFrame(exhibit.wall, exhibit.at);
  const [hover, setHover] = useState(false);
  const placard = useMemo(
    () =>
      placardTexture(artwork.title, [artwork.artist, artwork.dateStart].filter(Boolean).join(", ")),
    [artwork],
  );
  useEffect(() => {
    if (!hover) return;
    document.body.style.cursor = "pointer";
    return () => {
      document.body.style.cursor = "";
    };
  }, [hover]);

  const point = (over: boolean) => (event: ThreeEvent<PointerEvent>) => {
    event.stopPropagation();
    setHover(over);
  };

  return (
    <group position={frame.position} rotation-y={frame.rotationY}>
      <mesh position={[0, 0, 0.05]}>
        <boxGeometry args={[width + 0.32, height + 0.32, 0.1]} />
        <meshStandardMaterial {...GILT} />
      </mesh>
      <mesh position={[0, 0, 0.09]}>
        <boxGeometry args={[width + 0.1, height + 0.1, 0.05]} />
        <meshStandardMaterial color="#e9dcc3" roughness={0.9} />
      </mesh>
      <mesh
        position={[0, 0, 0.125]}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(exhibit.id);
        }}
        onPointerOver={point(true)}
        onPointerOut={point(false)}
      >
        <planeGeometry args={[width, height]} />
        <meshStandardMaterial
          map={canvas.texture}
          roughness={0.75}
          emissive="#ffffff"
          emissiveMap={canvas.texture}
          emissiveIntensity={active ? 0.32 : hover ? 0.3 : 0.22}
        />
      </mesh>
      <mesh position={[-width / 2 - 0.58, -height / 2 + 0.25, 0.03]}>
        <planeGeometry args={[0.64, 0.32]} />
        <meshStandardMaterial map={placard} roughness={0.8} />
      </mesh>
      <mesh position={[0, height / 2 + 0.32, 0.24]} rotation-z={Math.PI / 2}>
        <cylinderGeometry args={[0.035, 0.035, width * 0.55, 12]} />
        <meshStandardMaterial
          color="#8a6a3a"
          metalness={0.9}
          roughness={0.3}
          emissive="#ffd9a0"
          emissiveIntensity={active ? 0.8 : 0.3}
        />
      </mesh>
      <mesh position={[0, 0.35, 0.015]} renderOrder={1}>
        <planeGeometry args={[width + 2.2, height + 2.4]} />
        <meshBasicMaterial
          map={glow}
          transparent
          depthWrite={false}
          blending={THREE.AdditiveBlending}
          opacity={active ? 0.55 : 0.35}
          toneMapped={false}
        />
      </mesh>
    </group>
  );
}

interface PaintingsProps {
  textures: ReadonlyMap<number, Canvas2D>;
  sizes: ReadonlyMap<string, Size>;
  activeExhibit: string | null;
  onSelect: (exhibitId: string) => void;
}

export const Paintings = memo(function Paintings({
  textures,
  sizes,
  activeExhibit,
  onSelect,
}: PaintingsProps) {
  const glow = useMemo(() => glowTexture("rgba(255,214,160,0.55)", "rgba(255,214,160,0)"), []);
  const featured = hungWorks.find((work) => work.exhibit.id === activeExhibit);
  return (
    <>
      {hungWorks.map((work) => {
        const canvas = textures.get(work.artwork.id);
        const size = sizes.get(work.exhibit.id);
        return canvas && size ? (
          <Painting
            key={work.exhibit.id}
            glow={glow}
            work={work}
            canvas={canvas}
            size={size}
            active={work.exhibit.id === activeExhibit}
            onSelect={onSelect}
          />
        ) : null;
      })}
      <FeatureLight work={featured} size={featured ? sizes.get(featured.exhibit.id) : undefined} />
    </>
  );
});

const PARKED: Vec3 = [0, 10, 0];

function FeatureLight({ work, size }: { work: HungWork | undefined; size: Size | undefined }) {
  const target = useMemo(() => new THREE.Object3D(), []);
  const frame = work ? wallFrame(work.exhibit.wall, work.exhibit.at) : null;
  const height = size?.height ?? 2;
  const position = frame ? offset(frame, 0, 1.8, frame.position[1] + height / 2 + 1.2) : PARKED;
  const aim = frame ? offset(frame, 0, 0, frame.position[1] - 0.2) : PARKED;
  target.position.set(...aim);
  target.updateMatrixWorld();
  return (
    <>
      <primitive object={target} />
      <spotLight
        position={position}
        target={target}
        angle={0.62}
        penumbra={0.8}
        intensity={frame ? 26 : 0}
        distance={7}
        decay={1.6}
        color="#ffe2b8"
      />
    </>
  );
}
