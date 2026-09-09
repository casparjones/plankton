// Virtuelle Ordner für die Sidebar-Projektliste.
//
// Projekte, deren Titel Slashes enthält (z.B. "my/server/xyz/foo"), werden als
// Verzeichnisbaum dargestellt: jedes Segment vor dem letzten "/" ist ein
// virtueller Ordner, das letzte Segment der Anzeigename des Projekts.
//
// Kollisionsregel: Existiert sowohl ein Projekt "test" als auch ein Ordner
// "test" (weil z.B. "test/untertest" existiert), wird das Projekt "test" in den
// Ordner "test" einsortiert und dort IMMER als erstes Kind angezeigt. Alle
// anderen Kinder folgen der Reihenfolge der Eingabe – d.h. der in der Sidebar
// eingestellten Sortierung. Ein Ordner wird an der Position eingereiht, an der
// sein erstes Projekt (nach Sortierung) auftaucht.
//
// Dieses Modul ist bewusst DOM-frei, damit es per `node --test` testbar ist.

import type { ProjectDoc } from '../types';

/** Trennzeichen für virtuelle Ordner im Projekttitel. */
export const FOLDER_SEPARATOR = '/';

export interface FolderNode {
  kind: 'folder';
  /** Anzeigename des Ordners (letztes Segment des Pfads) */
  name: string;
  /** Voller Pfad, z.B. "my/server" – Schlüssel für Auf/Zu-Persistenz */
  path: string;
  /** Kinder in Anzeigereihenfolge (Self-Projekt zuerst, dann nach Sortierung) */
  children: TreeNode[];
  /** Anzahl aller Projekte in diesem Ordner inkl. Unterordner */
  projectCount: number;
}

export interface ProjectNode {
  kind: 'project';
  /** Anzeigename (letztes Pfad-Segment, bei Self-Projekt der Ordnername) */
  name: string;
  project: ProjectDoc;
  /** true, wenn das Projekt den gleichen Pfad wie sein umgebender Ordner hat */
  isFolderSelf: boolean;
}

export type TreeNode = FolderNode | ProjectNode;

/**
 * Zerlegt einen Projekttitel in Pfad-Segmente. Segmente werden getrimmt,
 * leere Segmente (doppelte oder abschließende Slashes) ignoriert.
 * Bleibt nichts übrig (Titel besteht nur aus Slashes/Whitespace), wird der
 * Original-Titel als einzelnes Segment zurückgegeben, damit das Projekt
 * trotzdem sichtbar bleibt.
 */
export function splitProjectPath(title: string): string[] {
  const parts = title
    .split(FOLDER_SEPARATOR)
    .map(s => s.trim())
    .filter(s => s.length > 0);
  return parts.length > 0 ? parts : [title];
}

/** Interner Arbeitsknoten während des Aufbaus. */
interface Builder {
  path: string;
  name: string;
  /** Projekt, das exakt diesen Ordnerpfad als Titel hat (Kollisionsfall) */
  self: ProjectDoc | null;
  /** Kinder in Reihenfolge des ersten Auftretens */
  order: Array<{ type: 'folder'; key: string } | { type: 'project'; project: ProjectDoc; name: string }>;
  folders: Map<string, Builder>;
}

function newBuilder(path: string, name: string): Builder {
  return { path, name, self: null, order: [], folders: new Map() };
}

/**
 * Baut aus einer (bereits sortierten) flachen Projektliste den Anzeigebaum.
 * Die Eingabereihenfolge bestimmt die Reihenfolge der Geschwister – mit der
 * einen Ausnahme, dass ein Self-Projekt in seinem Ordner immer zuerst steht.
 */
export function buildProjectTree(projects: ProjectDoc[]): TreeNode[] {
  const root = newBuilder('', '');

  // 1. Durchlauf: Alle Ordnerpfade anlegen, die durch Projekte mit
  //    Unterpfaden entstehen. Nötig, um Kollisionen ("test" vs. "test/…")
  //    unabhängig von der Eingabereihenfolge zu erkennen.
  const folderPaths = new Set<string>();
  for (const p of projects) {
    const segs = splitProjectPath(p.title);
    for (let i = 1; i < segs.length; i++) {
      folderPaths.add(segs.slice(0, i).join(FOLDER_SEPARATOR));
    }
  }

  // 2. Durchlauf: Projekte in Reihenfolge einsortieren.
  for (const p of projects) {
    const segs = splitProjectPath(p.title);
    const fullPath = segs.join(FOLDER_SEPARATOR);

    // Kollision: Projekt hat denselben Pfad wie ein Ordner → wird dessen Self.
    const isSelf = folderPaths.has(fullPath);
    const folderSegs = isSelf ? segs : segs.slice(0, -1);

    let node = root;
    for (let i = 0; i < folderSegs.length; i++) {
      const key = folderSegs[i];
      let child = node.folders.get(key);
      if (!child) {
        child = newBuilder(folderSegs.slice(0, i + 1).join(FOLDER_SEPARATOR), key);
        node.folders.set(key, child);
        // Ordner erscheint an der Position seines ersten Projekts
        node.order.push({ type: 'folder', key });
      }
      node = child;
    }

    if (isSelf) {
      // Sollte es (durch Duplikat-Titel) mehrere Self-Projekte geben, gewinnt
      // das erste nach Sortierung; weitere werden als normale Kinder gelistet.
      if (!node.self) {
        node.self = p;
      } else {
        node.order.push({ type: 'project', project: p, name: segs[segs.length - 1] });
      }
    } else {
      node.order.push({ type: 'project', project: p, name: segs[segs.length - 1] });
    }
  }

  return finalize(root).children;
}

/** Wandelt den Arbeitsbaum in den fertigen, unveränderlichen Anzeigebaum um. */
function finalize(b: Builder): FolderNode {
  const children: TreeNode[] = [];
  let projectCount = 0;

  if (b.self) {
    children.push({ kind: 'project', name: b.name, project: b.self, isFolderSelf: true });
    projectCount++;
  }

  for (const entry of b.order) {
    if (entry.type === 'folder') {
      const folder = finalize(b.folders.get(entry.key)!);
      children.push(folder);
      projectCount += folder.projectCount;
    } else {
      children.push({ kind: 'project', name: entry.name, project: entry.project, isFolderSelf: false });
      projectCount++;
    }
  }

  return { kind: 'folder', name: b.name, path: b.path, children, projectCount };
}

/** Liefert alle Ordnerpfade, in denen das Projekt liegt (für Auto-Aufklappen des aktiven Projekts). */
export function ancestorFolderPaths(title: string, allProjects: ProjectDoc[]): string[] {
  const segs = splitProjectPath(title);
  const fullPath = segs.join(FOLDER_SEPARATOR);
  // Ist das Projekt ein Self-Projekt, liegt es IM gleichnamigen Ordner
  const hasChildren = allProjects.some(p => {
    const other = splitProjectPath(p.title);
    return other.length > segs.length && other.slice(0, segs.length).join(FOLDER_SEPARATOR) === fullPath;
  });
  const depth = hasChildren ? segs.length : segs.length - 1;
  const paths: string[] = [];
  for (let i = 1; i <= depth; i++) paths.push(segs.slice(0, i).join(FOLDER_SEPARATOR));
  return paths;
}

// ─── Drag & Drop in Ordner ───────────────────────────────────────────────────

export interface MovePlan {
  /** Alle vom Verschieben betroffenen Projekte (bei Ordnern: rekursiv) */
  affected: ProjectDoc[];
  /** Nur die Projekte, deren Titel sich tatsächlich ändert */
  renames: Array<{ project: ProjectDoc; newTitle: string }>;
}

/** Alle Projekte eines Ordners (rekursiv), in Anzeigereihenfolge. */
export function collectFolderProjects(node: FolderNode): ProjectDoc[] {
  const out: ProjectDoc[] = [];
  for (const c of node.children) {
    if (c.kind === 'project') out.push(c.project);
    else out.push(...collectFolderProjects(c));
  }
  return out;
}

/**
 * Plant das Verschieben eines Baum-Knotens in einen Ziel-Ordner ("" = oberste
 * Ebene). Ein Projekt behält sein letztes Titel-Segment und bekommt den
 * Zielpfad als Prefix; bei einem Ordner behalten alle enthaltenen Projekte den
 * Ordnernamen und alles darunter, nur der Pfad davor wird ersetzt.
 * Liefert null, wenn ein Ordner in sich selbst oder einen Unterordner gezogen wird.
 */
export function planProjectMove(node: TreeNode, targetFolderPath: string): MovePlan | null {
  const targetSegs = targetFolderPath.trim() ? splitProjectPath(targetFolderPath) : [];

  const target = targetSegs.join(FOLDER_SEPARATOR);

  if (node.kind === 'project') {
    const segs = splitProjectPath(node.project.title);
    const ownPath = segs.join(FOLDER_SEPARATOR);
    // Self-Projekt zurück in seinen eigenen Ordner → es liegt dort bereits
    if (node.isFolderSelf && target === ownPath) return { affected: [node.project], renames: [] };
    const newTitle = [...targetSegs, segs[segs.length - 1]].join(FOLDER_SEPARATOR);
    return {
      affected: [node.project],
      renames: newTitle !== node.project.title ? [{ project: node.project, newTitle }] : [],
    };
  }

  if (target === node.path || target.startsWith(node.path + FOLDER_SEPARATOR)) return null;

  const folderDepth = splitProjectPath(node.path).length;
  const affected = collectFolderProjects(node);
  const renames: MovePlan['renames'] = [];
  for (const project of affected) {
    const segs = splitProjectPath(project.title);
    // Ordnername (letztes Segment des Ordnerpfads) und alles danach bleiben
    const newTitle = [...targetSegs, ...segs.slice(folderDepth - 1)].join(FOLDER_SEPARATOR);
    if (newTitle !== project.title) renames.push({ project, newTitle });
  }
  return { affected, renames };
}
