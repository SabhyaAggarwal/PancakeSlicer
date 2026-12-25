import { useSyncExternalStore } from 'react';
import { cameraCommand, type CameraView } from '../camera';
import { sectionView, setSection, subscribeSection } from '../plater/section';
import { useStore } from '../state/store';
import { toggleTopSurfaces, useTopSurfaces } from '../top-surfaces';
import type { MenuEntry } from './Menu';

type Axis = [number, number, number];
export const CAMERA_FACES: { view: CameraView; label: string; n: Axis; u: Axis; v: Axis }[] = [
  { view: 'top', label: 'Top', n: [0, 0, 1], u: [1, 0, 0], v: [0, -1, 0] },
  { view: 'bottom', label: 'Bottom', n: [0, 0, -1], u: [1, 0, 0], v: [0, 1, 0] },
  { view: 'front', label: 'Front', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { view: 'rear', label: 'Back', n: [0, 1, 0], u: [-1, 0, 0], v: [0, 0, -1] },
  { view: 'left', label: 'Left', n: [-1, 0, 0], u: [0, -1, 0], v: [0, 0, -1] },
  { view: 'right', label: 'Right', n: [1, 0, 0], u: [0, 1, 0], v: [0, 0, -1] },
];

export function useViewItems(): MenuEntry[] {
  const section = useSyncExternalStore(subscribeSection, sectionView), surfaces = useTopSurfaces();
  const hasObjects = useStore((s) => s.objects.length > 0), prepare = useStore((s) => s.tab === 'prepare');
  const cut = section.open || section.ratio > 0;
  return [
    ...(prepare ? [{ label: 'Fit view', disabled: !hasObjects, action: () => window.dispatchEvent(new CustomEvent('camera-fit')) }] : []),
    { label: 'Default view', action: () => cameraCommand('plate') },
    ...CAMERA_FACES.map((face) => ({ label: `${face.label} view`, action: () => cameraCommand(face.view) })),
    ...(prepare ? ['sep' as const,
      { label: 'Section view', checked: cut, disabled: !hasObjects, action: () => setSection(cut ? { open: false, ratio: 0 } : { open: true, ratio: 0.5 }) },
      { label: 'Top surfaces', checked: surfaces !== 'off', disabled: !hasObjects, action: () => toggleTopSurfaces() }] : []),
  ];
}
