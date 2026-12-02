import React from 'react';
import type { MascotCoatId } from '../lib/prefs';

export type MascotMood = 'idle' | 'think' | 'work' | 'write' | 'happy' | 'error' | 'sleep';

export interface CoatMeta {
  id: MascotCoatId;
  species: 'cat' | 'dog';
  nameEn: string;
  nameZh: string;
  base: string;
  patchA?: string;
  patchB?: string;
  muzzle?: string;
  earDrop?: boolean;
  spots?: boolean;
  siamese?: boolean;
  huskyMask?: boolean;
  eyebrows?: string;
  tongue?: boolean;
}

export const MASCOT_COATS: readonly CoatMeta[] = [
  // Cats (7)
  { id: 'ghost', species: 'cat', nameEn: 'Ghost', nameZh: '小白', base: '#FFFFFF' },
  { id: 'cow', species: 'cat', nameEn: 'Tuxedo', nameZh: '奶牛猫', base: '#FFFFFF', patchA: '#26262E' },
  { id: 'calico', species: 'cat', nameEn: 'Calico', nameZh: '三花', base: '#FFFDF8', patchA: '#EA9043', patchB: '#282830' },
  { id: 'ginger', species: 'cat', nameEn: 'Ginger', nameZh: '橘猫', base: '#F2A354', patchA: '#D97B29', muzzle: '#FBE5C8' },
  { id: 'black', species: 'cat', nameEn: 'Black', nameZh: '黑猫', base: '#27272F' },
  { id: 'blue', species: 'cat', nameEn: 'Blue', nameZh: '蓝猫', base: '#8E99AD', patchA: '#6E7A90' },
  { id: 'siamese', species: 'cat', nameEn: 'Siamese', nameZh: '暹罗', base: '#F5EAD7', patchA: '#463730', siamese: true },
  // Dogs (7)
  { id: 'shiba', species: 'dog', nameEn: 'Shiba', nameZh: '柴犬', base: '#E49B54', muzzle: '#FCF4E6', eyebrows: '#FCF4E6', tongue: true },
  { id: 'husky', species: 'dog', nameEn: 'Husky', nameZh: '哈士奇', base: '#6D7686', muzzle: '#F6F7FA', huskyMask: true, tongue: true },
  { id: 'border', species: 'dog', nameEn: 'Collie', nameZh: '边牧', base: '#2A2B33', muzzle: '#FFFFFF', huskyMask: true },
  { id: 'shepherd', species: 'dog', nameEn: 'Shepherd', nameZh: '德牧', base: '#C78A4B', patchA: '#2B282A', muzzle: '#2B282A' },
  { id: 'golden', species: 'dog', nameEn: 'Golden', nameZh: '金毛', base: '#EAC07B', muzzle: '#F8DFB1', earDrop: true, tongue: true },
  { id: 'rottweiler', species: 'dog', nameEn: 'Rottweiler', nameZh: '罗威纳', base: '#26252B', muzzle: '#C67B42', eyebrows: '#C67B42', earDrop: true },
  { id: 'dalmatian', species: 'dog', nameEn: 'Dalmatian', nameZh: '斑点狗', base: '#FFFFFF', patchA: '#26262E', earDrop: true, spots: true },
];

const COAT_MAP = new Map<MascotCoatId, CoatMeta>(MASCOT_COATS.map((c) => [c.id, c]));

/**
 * Minimalist geometric line-art mascot companion for Baton.
 * Proportioned cleanly on a 64x50 frame with 14 selectable cat & dog coats
 * and calm state-driven moods (idle, think, work, write, happy, error, sleep).
 */
export function Mascot({
  size = 84,
  coat = 'ghost',
  mood = 'idle',
  still = false,
  className = '',
}: {
  size?: number;
  coat?: MascotCoatId;
  mood?: MascotMood;
  still?: boolean;
  className?: string;
}) {
  const meta = COAT_MAP.get(coat) ?? MASCOT_COATS[0];
  const isDarkCoat = meta.id === 'black' || meta.id === 'rottweiler' || meta.id === 'border';
  const ink = isDarkCoat && !meta.muzzle ? '#F3F4F8' : '#16161D';
  const clipId = React.useId();

  const width = size;
  const height = Math.round((size * 50) / 64);
  const animated = !still && size >= 16;

  let bodyAnim: string | undefined;
  let tailAnim: string | undefined;
  if (animated) {
    if (mood === 'idle') {
      bodyAnim = 'mascot-breathe 3.6s ease-in-out infinite';
      tailAnim = 'mascot-tail-wag 3.6s ease-in-out infinite';
    } else if (mood === 'sleep') {
      bodyAnim = 'mascot-breathe 4.4s ease-in-out infinite';
    } else if (mood === 'think') {
      bodyAnim = 'mascot-think-float 2.2s ease-in-out infinite';
      tailAnim = 'mascot-tail-wag 2.6s ease-in-out infinite';
    } else if (mood === 'work') {
      bodyAnim = 'mascot-work-bob 0.72s ease-in-out infinite';
      tailAnim = 'mascot-tail-fast 0.45s ease-in-out infinite';
    } else if (mood === 'write') {
      bodyAnim = 'mascot-work-bob 0.48s ease-in-out infinite';
      tailAnim = 'mascot-tail-fast 0.34s ease-in-out infinite';
    } else if (mood === 'happy') {
      bodyAnim = 'mascot-happy 0.62s cubic-bezier(0.22, 1, 0.36, 1) 1';
      tailAnim = 'mascot-tail-fast 0.32s ease-in-out 2';
    }
  }

  // Body silhouette centered at x=29 so right side leaves clean space for the tail
  const bodyPath = meta.earDrop
    ? 'M 14 20 C 14 11 21 9 29 9 C 37 9 44 11 44 20 L 46 39 C 46.5 45 41 47 36 44.5 C 32.5 42.8 25.5 42.8 22 44.5 C 17 47 11.5 45 12 39 Z'
    : 'M 14 23 L 15.5 11.5 C 16 8.8 18.8 8.6 20.6 10.6 L 24 14.2 C 26.8 13.4 31.2 13.4 34 14.2 L 37.4 10.6 C 39.2 8.6 42 8.8 42.5 11.5 L 44 23 L 46 39 C 46.5 45 41 47 36 44.5 C 32.5 42.8 25.5 42.8 22 44.5 C 17 47 11.5 45 12 39 Z';

  const tailPath =
    meta.species === 'dog'
      ? 'M 45.5 34 C 52 33 56 26 52.5 20.5'
      : 'M 45.5 35 C 53 35 57.5 29.5 55.5 23.5 C 54.4 20.2 50.5 20.5 50 23.2';

  const eyeShiftX = mood === 'think' ? 2 : 0;
  const eyeShiftY = mood === 'think' ? -1.8 : mood === 'write' ? 1.8 : 0;

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 64 50"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 overflow-visible ${className}`}
    >
      <defs>
        <clipPath id={clipId}>
          <path d={bodyPath} />
        </clipPath>
      </defs>

      {/* Tail */}
      <g
        style={{
          transformOrigin: '45.5px 34.5px',
          animation: tailAnim,
        }}
      >
        <path
          d={tailPath}
          stroke="var(--pip-line)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />
      </g>

      {/* Main animated body */}
      <g
        style={{
          transformOrigin: '29px 44px',
          animation: bodyAnim,
        }}
      >
        {/* Base coat */}
        <path d={bodyPath} fill={meta.base} />

        {/* Clipped coat markings */}
        <g clipPath={`url(#${clipId})`}>
          {meta.id === 'cow' && meta.patchA && (
            <>
              <path d="M 10 8 L 27 8 L 24 23 L 10 21 Z" fill={meta.patchA} />
              <circle cx="43" cy="36" r="8" fill={meta.patchA} />
            </>
          )}
          {meta.id === 'calico' && meta.patchA && meta.patchB && (
            <>
              <circle cx="17" cy="15" r="10" fill={meta.patchA} />
              <circle cx="42" cy="17" r="8.5" fill={meta.patchB} />
              <circle cx="43" cy="39" r="7" fill={meta.patchA} />
            </>
          )}
          {meta.id === 'ginger' && meta.patchA && (
            <>
              <path d="M 26 11 V 18 M 29 11 V 19 M 32 11 V 18" stroke={meta.patchA} strokeWidth="2.1" strokeLinecap="round" />
              <ellipse cx="29" cy="38" rx="11" ry="8" fill={meta.muzzle} />
            </>
          )}
          {meta.id === 'blue' && meta.patchA && (
            <path d="M 11 10 L 47 10 L 47 17 C 37 14 21 14 11 17 Z" fill={meta.patchA} opacity="0.45" />
          )}
          {meta.siamese && meta.patchA && (
            <>
              <circle cx="17" cy="12" r="7" fill={meta.patchA} />
              <circle cx="41" cy="12" r="7" fill={meta.patchA} />
              <ellipse cx="29" cy="28" rx="10.5" ry="7.2" fill={meta.patchA} />
            </>
          )}
          {meta.huskyMask && meta.muzzle && (
            <path
              d="M 15 48 L 15 28 C 15 22 21 20 25.5 23 L 29 18 L 32.5 23 C 37 20 43 22 43 28 L 43 48 Z"
              fill={meta.muzzle}
            />
          )}
          {meta.id === 'shiba' && meta.muzzle && (
            <path
              d="M 13 48 L 14 31 C 18 28 24 27 29 30 C 34 27 40 28 44 31 L 45 48 Z"
              fill={meta.muzzle}
            />
          )}
          {meta.id === 'shepherd' && meta.patchA && (
            <>
              <path d="M 11 7 L 24 19 L 11 21 Z" fill={meta.patchA} />
              <path d="M 47 7 L 34 19 L 47 21 Z" fill={meta.patchA} />
              <ellipse cx="29" cy="31" rx="7.5" ry="5.5" fill={meta.patchA} opacity="0.85" />
            </>
          )}
          {meta.id === 'golden' && meta.muzzle && (
            <ellipse cx="29" cy="34" rx="11" ry="8" fill={meta.muzzle} opacity="0.7" />
          )}
          {meta.id === 'rottweiler' && meta.muzzle && (
            <>
              <ellipse cx="29" cy="33" rx="8.5" ry="5.5" fill={meta.muzzle} />
              <ellipse cx="20" cy="43" rx="5" ry="4" fill={meta.muzzle} opacity="0.85" />
              <ellipse cx="38" cy="43" rx="5" ry="4" fill={meta.muzzle} opacity="0.85" />
            </>
          )}
          {meta.spots && meta.patchA && (
            <>
              <circle cx="19" cy="17" r="2.4" fill={meta.patchA} />
              <circle cx="39" cy="20" r="2.8" fill={meta.patchA} />
              <circle cx="18" cy="36" r="2.5" fill={meta.patchA} />
              <circle cx="38" cy="38" r="2.2" fill={meta.patchA} />
              <circle cx="29" cy="40" r="1.9" fill={meta.patchA} />
            </>
          )}
        </g>

        {/* Drop-ear flaps for floppy-eared dogs */}
        {meta.earDrop && (
          <>
            <path
              d="M 14 17 C 9.5 19 8.5 26 11 31 C 12.5 32.2 14.5 31 15 28"
              fill={meta.id === 'golden' ? '#D6A45B' : meta.id === 'dalmatian' ? '#26262E' : meta.base}
              stroke="var(--pip-line)"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M 44 17 C 48.5 19 49.5 26 47 31 C 45.5 32.2 43.5 31 43 28"
              fill={meta.id === 'golden' ? '#D6A45B' : meta.id === 'dalmatian' ? '#26262E' : meta.base}
              stroke="var(--pip-line)"
              strokeWidth="2.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </>
        )}

        {/* Crisp body outline */}
        <path
          d={bodyPath}
          stroke="var(--pip-line)"
          strokeWidth="3.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          fill="none"
        />

        {/* Dog eyebrows */}
        {meta.eyebrows && (
          <>
            <circle cx="22.5" cy="21" r="1.45" fill={meta.eyebrows} />
            <circle cx="35.5" cy="21" r="1.45" fill={meta.eyebrows} />
          </>
        )}

        {/* Eyes */}
        <g
          style={{
            transformOrigin: '29px 26.5px',
            animation:
              animated && (mood === 'idle' || mood === 'think')
                ? 'mascot-blink 4.6s ease-in-out infinite'
                : undefined,
          }}
        >
          {mood === 'sleep' ? (
            <>
              <path d="M 20.5 27 H 25.2" stroke={meta.siamese ? '#F5EAD7' : ink} strokeWidth="2.4" strokeLinecap="round" />
              <path d="M 32.8 27 H 37.5" stroke={meta.siamese ? '#F5EAD7' : ink} strokeWidth="2.4" strokeLinecap="round" />
            </>
          ) : mood === 'happy' ? (
            <>
              <path d="M 20.5 27.5 Q 23 23.8 25.5 27.5" stroke={meta.siamese ? '#F5EAD7' : ink} strokeWidth="2.4" strokeLinecap="round" fill="none" />
              <path d="M 32.5 27.5 Q 35 23.8 37.5 27.5" stroke={meta.siamese ? '#F5EAD7' : ink} strokeWidth="2.4" strokeLinecap="round" fill="none" />
            </>
          ) : mood === 'error' ? (
            <>
              <path d="M 21 24.8 L 25 28.8 M 25 24.8 L 21 28.8" stroke={meta.siamese ? '#F5EAD7' : ink} strokeWidth="2.2" strokeLinecap="round" />
              <path d="M 33 24.8 L 37 28.8 M 37 24.8 L 33 28.8" stroke={meta.siamese ? '#F5EAD7' : ink} strokeWidth="2.2" strokeLinecap="round" />
            </>
          ) : meta.species === 'cat' && mood === 'idle' ? (
            <>
              <ellipse cx={23 + eyeShiftX} cy={26.5 + eyeShiftY} rx="1.75" ry="2.8" fill={meta.siamese ? '#7CC4FA' : ink} />
              <ellipse cx={35 + eyeShiftX} cy={26.5 + eyeShiftY} rx="1.75" ry="2.8" fill={meta.siamese ? '#7CC4FA' : ink} />
            </>
          ) : (
            <>
              <circle
                cx={23 + eyeShiftX}
                cy={26.5 + eyeShiftY}
                r={mood === 'work' ? 2.55 : 2.15}
                fill={meta.siamese ? '#7CC4FA' : ink}
              />
              <circle
                cx={35 + eyeShiftX}
                cy={26.5 + eyeShiftY}
                r={mood === 'work' ? 2.55 : 2.15}
                fill={meta.siamese ? '#7CC4FA' : ink}
              />
            </>
          )}
        </g>

        {/* Cat whiskers or dog nose / tongue */}
        {meta.species === 'cat' ? (
          <g stroke={ink} strokeWidth="1.65" strokeLinecap="round" opacity={isDarkCoat ? 0.65 : 0.8}>
            <path d="M 16.5 25.5 L 19.5 26" />
            <path d="M 16.2 28.8 L 19.4 28.5" />
            <path d="M 41.5 25.5 L 38.5 26" />
            <path d="M 41.8 28.8 L 38.6 28.5" />
          </g>
        ) : (
          <g>
            <ellipse cx="29" cy="30.2" rx="2.3" ry="1.65" fill="#16161D" />
            {meta.tongue && mood !== 'sleep' && mood !== 'error' && (
              <path d="M 27.6 32.5 C 27.6 35 30.4 35 30.4 32.5 Z" fill="#EF7B88" />
            )}
          </g>
        )}
      </g>
    </svg>
  );
}
