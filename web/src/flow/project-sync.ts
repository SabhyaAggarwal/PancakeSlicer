import { onLiveEvent } from '../live-events';
import { sessionId } from '../api/session';
import type { ProjectMeta, ProjectStore, StoredDocBase } from '../persist/backend';
import { readSlices } from '../persist/workspace';
import type { StoredDoc } from '../persist/session';
import { savedDocument, savedVersionBase } from '../projects/versions';
import { sameContents, snapshot, stepOpen, undoable, type Doc } from '../state/history';
import { getState, newId, reserveIds, setState, type State } from '../state/store';
import { importing } from './import';
import { project } from './project';
import { mergeDocuments, onPlate, sameDocument } from './project-merge';
import { recoveryDocument } from './project-recovery';
import { tools } from './tools';
import { versionShown } from './version-view';
import { restoreSlices } from './workspace';

export interface ProjectChange { project: string; revision: number; session: string; deleted?: boolean; meta?: ProjectMeta }
export interface SyncRuntime {
  storage(): ProjectStore | null; known: Set<string>;
  adopt(action: () => void): void;
  synced(id: string, meta: ProjectMeta, dirty: boolean): Promise<void>;
  changed(change: ProjectChange): void; refreshList(): void;
}

const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });
const inHand = () => tools.get().value === 'dragging' || stepOpen() || importing.machine.get().value === 'running';
const codec = () => import('../persist/session');
const named = (doc: StoredDocBase, meta: ProjectMeta) => ({ ...recoveryDocument(doc), projectName: meta.name }) as StoredDoc;
const highestId = (doc: StoredDoc) => Math.max(0, ...[...doc.objects, ...doc.projectPlates.flatMap((p) => p.objects)]
  .flatMap((o) => [o.id, ...o.instances.map((i) => i.id), ...(o.volumes ?? []).map((v) => v.id)]));

export async function syncProject(runtime: SyncRuntime, id: string, saving = false): Promise<boolean> {
  const here = () => project.get().context.id === id && !versionShown() && project.get().value !== 'opening';
  const { encode, decode } = await codec();
  let record: Awaited<ReturnType<ProjectStore['load']>> = null;
  while (here()) {
    if (inHand() || !saving && project.get().value === 'saving') { await pause(100); continue; }
    record ??= await runtime.storage()?.load(id) ?? null;
    if (!record) return false;
    const { meta, doc } = record;
    if ((meta.revision ?? 0) <= project.get().context.revision) return true;
    const base = savedDocument(id), mine = snapshot();
    if (!base) return false;
    const [from, own] = await Promise.all([encode(base), encode(mine)]), theirs = named(doc, meta);
    reserveIds(highestId(theirs));
    const dirty = !sameDocument(own.stored, from.stored);
    const target = dirty ? mergeDocuments(from.stored, own.stored, theirs, newId) : onPlate(theirs, mine.plateIndex);
    const live = { doc: mine, stored: own.stored }, asset = (key: string) => runtime.storage()!.getBlob(id, key);
    const fields = await decode(target, asset, live), saved = dirty ? await decode(theirs, asset, live) : null;
    if (!here()) return true;
    if (inHand() || !saving && project.get().value === 'saving' || !sameContents(mine, snapshot())) continue;
    for (const key of Object.keys(doc.files ?? {})) runtime.known.add(`${id}/${key}`);
    runtime.adopt(() => undoable('Synced changes', () => setState(shown(fields))));
    savedVersionBase(id, saved ? { ...snapshot(), ...shown(saved), selected: null } as Doc : snapshot());
    await runtime.synced(id, meta, dirty);
    void refreshSlices(id);
    return true;
  }
  return true;
}
function shown(fields: Partial<State>): Partial<State> {
  const { selected: _selected, projectSlots: _slots, ...rest } = fields;
  return rest;
}

async function refreshSlices(id: string) {
  if (getState().api?.mock) return;
  const slices = await readSlices(id).catch((error: unknown) => { console.warn('Slices not read', error); return undefined; });
  if (project.get().context.id === id) restoreSlices(id, slices);
}

export function followProjects(runtime: SyncRuntime) {
  const heard = <T extends { project?: string; session?: string }>(data: string, act: (change: T) => void) => {
    const change = JSON.parse(data) as T;
    if (change.project && change.session !== sessionId) act(change);
  };
  onLiveEvent('project', (data) => heard<ProjectChange>(data, runtime.changed));
  onLiveEvent('sliced', (data) => heard<{ project: string }>(data, ({ project: id }) => {
    if (id === project.get().context.id && project.get().value !== 'opening') void refreshSlices(id);
  }));
  onLiveEvent('sync', runtime.refreshList);
}
