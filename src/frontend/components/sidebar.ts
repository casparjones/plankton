// Sidebar: Projektliste gruppiert nach Owner, aufklappbar, mit Drag&Drop.
// Enthält Suche (Frontend-Filter) und Sortierung (persistiert in localStorage).
// Projekte mit "/" im Titel werden als virtuelle Ordner dargestellt (siehe project-tree.ts).

import Sortable from 'sortablejs';
import type { SortableEvent } from 'sortablejs';
import api from '../api';
import { state } from '../state';
import { openProject, deleteProject, loadProjects, createProject } from '../services/project-service';
import { toastPrompt } from '../toast';
import { toast, toastConfirm } from '../toast';
import { t } from '../i18n';
import type { ProjectDoc } from '../types';
import { buildProjectTree, ancestorFolderPaths, planProjectMove } from './project-tree';
import type { MovePlan } from './project-tree';
import type { TreeNode, FolderNode } from './project-tree';

const UNASSIGNED = '__unassigned__';

// ─── Suche & Sortierung ─────────────────────────────────────────────────────

export type SortMode = 'custom' | 'alpha-asc' | 'alpha-desc' | 'updated-desc' | 'updated-asc' | 'task-count';

const SORT_STORAGE_KEY = 'plankton_sidebar_sort';

let currentSearch = '';
let currentSort: SortMode = (localStorage.getItem(SORT_STORAGE_KEY) as SortMode) || 'custom';
let sortDropdownOpen = false;

function getProjectLastUpdated(p: ProjectDoc): number {
  if (!p.tasks || p.tasks.length === 0) return 0;
  return Math.max(...p.tasks.map(task => {
    const d = task.updated_at ? new Date(task.updated_at).getTime() : 0;
    return isNaN(d) ? 0 : d;
  }));
}

function sortProjects(projects: ProjectDoc[]): ProjectDoc[] {
  if (currentSort === 'custom') return projects;
  const sorted = [...projects];
  switch (currentSort) {
    case 'alpha-asc':
      sorted.sort((a, b) => a.title.localeCompare(b.title));
      break;
    case 'alpha-desc':
      sorted.sort((a, b) => b.title.localeCompare(a.title));
      break;
    case 'updated-desc':
      sorted.sort((a, b) => getProjectLastUpdated(b) - getProjectLastUpdated(a));
      break;
    case 'updated-asc':
      sorted.sort((a, b) => getProjectLastUpdated(a) - getProjectLastUpdated(b));
      break;
    case 'task-count':
      sorted.sort((a, b) => (b.tasks?.length ?? 0) - (a.tasks?.length ?? 0));
      break;
  }
  return sorted;
}

function filterProjects(projects: ProjectDoc[]): ProjectDoc[] {
  if (!currentSearch.trim()) return projects;
  const q = currentSearch.trim().toLowerCase();
  return projects.filter(p =>
    p.title.toLowerCase().includes(q) ||
    (p.slug && p.slug.toLowerCase().includes(q))
  );
}

function sortModeLabel(mode: SortMode): string {
  switch (mode) {
    case 'custom':       return t('sidebar.sortCustom');
    case 'alpha-asc':    return t('sidebar.sortAlphaAsc');
    case 'alpha-desc':   return t('sidebar.sortAlphaDesc');
    case 'updated-desc': return t('sidebar.sortUpdatedDesc');
    case 'updated-asc':  return t('sidebar.sortUpdatedAsc');
    case 'task-count':   return t('sidebar.sortTaskCount');
  }
}

function setSort(mode: SortMode): void {
  currentSort = mode;
  localStorage.setItem(SORT_STORAGE_KEY, mode);
  sortDropdownOpen = false;
  renderProjectList();
}

let searchVisible = false;

function createSidebarHeader(): HTMLDivElement {
  const container = document.createElement('div');
  container.className = 'sidebar-search-sort px-3 pt-2 pb-1.5 border-b border-border sticky top-0 bg-surface z-10';
  container.id = 'sidebar-search-sort';

  // Icon-Button-Zeile: + Projekt links, Search+Sort rechts
  const iconRow = document.createElement('div');
  iconRow.className = 'flex items-center justify-between mb-1';

  // + Projekt Button (links)
  const newProjectBtn = document.createElement('button');
  newProjectBtn.id = 'new-project-btn';
  newProjectBtn.className = 'bg-transparent border border-border rounded-md text-text-dim cursor-pointer font-sans text-[11px] px-2 h-7 flex items-center gap-1 leading-none transition-all hover:border-accent hover:text-accent';
  newProjectBtn.textContent = t('sidebar.newProject') || '+ Projekt';
  newProjectBtn.addEventListener('click', async () => {
    const name = await toastPrompt(t('sidebar.newProject') || '+ Projekt', t('sidebar.projectPlaceholder') || 'Projektname…');
    if (name) createProject(name);
  });
  iconRow.appendChild(newProjectBtn);

  // Rechte Icon-Gruppe: Search + Sort
  const rightBtns = document.createElement('div');
  rightBtns.className = 'flex items-center gap-1';

  // Such-Button
  const searchToggleBtn = document.createElement('button');
  searchToggleBtn.id = 'sidebar-search-toggle';
  searchToggleBtn.className = 'bg-transparent border border-border rounded-md text-text-dim cursor-pointer text-sm w-7 h-7 flex items-center justify-center leading-none transition-all hover:border-accent hover:text-accent';
  searchToggleBtn.innerHTML = '&#128269;';
  searchToggleBtn.title = t('sidebar.searchPlaceholder') || 'Suche';
  searchToggleBtn.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    searchVisible = !searchVisible;
    const wrap = document.getElementById('sidebar-search-wrap');
    if (wrap) {
      wrap.style.display = searchVisible ? 'block' : 'none';
    }
    if (searchVisible) {
      const input = document.getElementById('sidebar-search-input') as HTMLInputElement | null;
      if (input) { input.focus(); }
    } else {
      // Suche schließen = Suchtext löschen
      currentSearch = '';
      const input = document.getElementById('sidebar-search-input') as HTMLInputElement | null;
      if (input) input.value = '';
      renderProjectList();
    }
  });
  rightBtns.appendChild(searchToggleBtn);

  // Sort-Button (Icon)
  const sortRow = document.createElement('div');
  sortRow.className = 'relative';

  const sortToggleBtn = document.createElement('button');
  sortToggleBtn.setAttribute('data-sort-toggle', '');
  sortToggleBtn.className = 'bg-transparent border border-border rounded-md text-text-dim cursor-pointer text-sm w-7 h-7 flex items-center justify-center leading-none transition-all hover:border-accent hover:text-accent';
  sortToggleBtn.innerHTML = '&#8597;';
  sortToggleBtn.title = t('sidebar.sortLabel') || 'Sortierung';

  sortToggleBtn.addEventListener('click', (e: Event) => {
    e.stopPropagation();
    sortDropdownOpen = !sortDropdownOpen;
    const dropdown = document.getElementById('sidebar-sort-dropdown');
    if (dropdown) {
      dropdown.style.display = sortDropdownOpen ? 'block' : 'none';
    }
  });
  sortRow.appendChild(sortToggleBtn);

  // Sort-Dropdown
  const sortDropdown = document.createElement('div');
  sortDropdown.id = 'sidebar-sort-dropdown';
  sortDropdown.className = 'absolute left-0 top-full mt-0.5 bg-surface border border-border rounded-md shadow-[0_4px_16px_rgba(0,0,0,0.3)] z-50 py-0.5 min-w-[160px]';
  sortDropdown.style.display = 'none';

  const sortModes: SortMode[] = ['custom', 'alpha-asc', 'alpha-desc', 'updated-desc', 'updated-asc', 'task-count'];
  for (const mode of sortModes) {
    const item = document.createElement('button');
    item.setAttribute('data-sort-option', mode);
    const isActive = mode === currentSort;
    if (isActive) item.setAttribute('data-sort-active', 'true');
    item.className = `sort-option w-full text-left px-3 py-1.5 text-[12px] font-sans cursor-pointer bg-transparent border-none transition-colors hover:bg-surface-2 hover:text-accent ${isActive ? 'sort-active text-accent' : 'text-text'}`;
    item.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    item.textContent = sortModeLabel(mode);
    item.addEventListener('click', (e: Event) => {
      e.stopPropagation();
      setSort(mode);
    });
    sortDropdown.appendChild(item);
  }
  sortRow.appendChild(sortDropdown);
  rightBtns.appendChild(sortRow);
  iconRow.appendChild(rightBtns);
  container.appendChild(iconRow);

  // Suchfeld (standardmäßig verborgen)
  const searchWrap = document.createElement('div');
  searchWrap.id = 'sidebar-search-wrap';
  searchWrap.className = 'relative mb-1';
  searchWrap.style.display = searchVisible ? 'block' : 'none';

  const searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.id = 'sidebar-search-input';
  searchInput.placeholder = t('sidebar.searchPlaceholder');
  searchInput.value = currentSearch;
  searchInput.autocomplete = 'off';
  searchInput.className = 'w-full bg-surface-2 border border-border rounded-md text-text font-sans text-[12px] px-2.5 py-1.5 pr-7 outline-none transition-colors focus:border-accent placeholder:text-text-dim';
  searchInput.addEventListener('input', () => {
    currentSearch = searchInput.value;
    renderProjectList();
  });
  searchInput.addEventListener('keydown', (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      currentSearch = '';
      searchInput.value = '';
      searchVisible = false;
      const wrap = document.getElementById('sidebar-search-wrap');
      if (wrap) wrap.style.display = 'none';
      renderProjectList();
    }
  });
  searchWrap.appendChild(searchInput);

  // Clear-Button im Suchfeld
  const clearBtn = document.createElement('button');
  clearBtn.className = 'absolute right-1.5 top-1/2 -translate-y-1/2 text-text-dim text-xs bg-transparent border-none cursor-pointer hover:text-text leading-none p-0.5';
  clearBtn.textContent = '×';
  clearBtn.title = 'Suche zurücksetzen';
  clearBtn.style.display = currentSearch ? 'block' : 'none';
  clearBtn.addEventListener('click', () => {
    currentSearch = '';
    searchInput.value = '';
    renderProjectList();
  });
  searchWrap.appendChild(clearBtn);
  container.appendChild(searchWrap);

  // Dropdown schließen bei Klick außerhalb
  document.addEventListener('click', () => {
    if (sortDropdownOpen) {
      sortDropdownOpen = false;
      const dropdown = document.getElementById('sidebar-sort-dropdown');
      if (dropdown) dropdown.style.display = 'none';
    }
  }, { once: false, capture: false });

  return container;
}

/** Initialisiert den Sidebar-Header (Suche + Sort) – wird einmalig aufgerufen. */
export function initSidebarHeader(): void {
  const list = document.getElementById('project-list');
  if (!list) return;
  // Header nur einmalig einfügen
  if (document.getElementById('sidebar-search-sort')) return;
  const header = createSidebarHeader();
  list.before(header);
}

// Welche Gruppen sind manuell auf-/zugeklappt (überlebt Re-Render)
const manualToggle = new Set<string>();

// SortableJS-Instanzen für Cleanup
let sortableInstances: Sortable[] = [];

function sortedGroupKeys(groups: Map<string, ProjectDoc[]>): string[] {
  const me = state.currentUser?.display_name || '';
  const keys = [...groups.keys()];
  return keys.sort((a, b) => {
    // Eigene Gruppe zuerst
    if (a === me) return -1;
    if (b === me) return 1;
    // Unassigned zuletzt
    if (a === UNASSIGNED) return 1;
    if (b === UNASSIGNED) return -1;
    return a.localeCompare(b);
  });
}

function isExpanded(key: string): boolean {
  if (manualToggle.has(key)) {
    // Toggle-State umkehren gegenüber Default
    const isMe = key === (state.currentUser?.display_name || '');
    return !isMe; // Wenn manuell getoggled: invertiert
  }
  // Default: eigene Gruppe offen, Rest zu
  return key === (state.currentUser?.display_name || '');
}

function toggleGroup(key: string): void {
  if (manualToggle.has(key)) {
    manualToggle.delete(key);
  } else {
    manualToggle.add(key);
  }
  renderProjectList();
}

/** Liest die DOM-Reihenfolge aller Projekt-Einträge (auch in Ordnern – Dokumentreihenfolge). */
function readDomOrderIds(): string[] {
  const allItems = document.querySelectorAll<HTMLElement>('#project-list .project-item[data-id]');
  return Array.from(allItems).map(el => el.dataset.id!).filter(Boolean);
}

async function persistProjectOrder(ids: string[] = readDomOrderIds()): Promise<void> {
  if (ids.length === 0) return;
  // Optimistisch: state.projects entsprechend umsortieren
  const idIndex = new Map(ids.map((id, i) => [id, i]));
  state.projects.sort((a, b) => {
    const ai = idIndex.get(a._id) ?? Number.MAX_SAFE_INTEGER;
    const bi = idIndex.get(b._id) ?? Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });
  try {
    await api.post('/api/projects/reorder', { ids });
    toast.success(t('sidebar.reorderSaved') || 'Reihenfolge gespeichert', { timeout: 1500 });
  } catch (err) {
    console.error('Reorder projects failed:', err);
    toast.error('Reihenfolge konnte nicht gespeichert werden');
  }
}

// ─── Virtuelle Ordner (Auf/Zu-Zustand) ──────────────────────────────────────

const FOLDER_STORAGE_KEY = 'plankton_sidebar_folders_collapsed';
/** Einrückung pro Ordner-Ebene in Pixel */
const INDENT_STEP = 14;

function loadCollapsedFolders(): string[] {
  try {
    const raw = localStorage.getItem(FOLDER_STORAGE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Zugeklappte Ordner. Schlüssel "<owner>::<pfad>", damit gleiche Pfade in verschiedenen Owner-Gruppen unabhängig sind. */
const collapsedFolders = new Set<string>(loadCollapsedFolders());

function saveCollapsedFolders(): void {
  try { localStorage.setItem(FOLDER_STORAGE_KEY, JSON.stringify([...collapsedFolders])); } catch {}
}

function folderKey(ownerKey: string, path: string): string {
  return `${ownerKey}::${path}`;
}

function isFolderExpanded(ownerKey: string, path: string): boolean {
  // Bei aktiver Suche immer alles aufklappen, damit Treffer sichtbar sind
  if (currentSearch.trim()) return true;
  return !collapsedFolders.has(folderKey(ownerKey, path));
}

function toggleFolder(ownerKey: string, path: string): void {
  const key = folderKey(ownerKey, path);
  if (collapsedFolders.has(key)) collapsedFolders.delete(key);
  else collapsedFolders.add(key);
  saveCollapsedFolders();
  renderProjectList();
}

/** Letztes Projekt, für das die Ordner automatisch aufgeklappt wurden. */
let lastAutoExpandedProjectId: string | null = null;

/** Klappt beim Projektwechsel alle Ordner auf, in denen das aktive Projekt liegt. */
function ensureActiveProjectVisible(): void {
  const active = state.project;
  if (!active || active._id === lastAutoExpandedProjectId) return;
  lastAutoExpandedProjectId = active._id;
  const ownerKey = active.owner || UNASSIGNED;
  let changed = false;
  for (const path of ancestorFolderPaths(active.title, state.projects)) {
    if (collapsedFolders.delete(folderKey(ownerKey, path))) changed = true;
  }
  if (changed) saveCollapsedFolders();
}

/** Enthält der Ordner (rekursiv) das aktive Projekt? */
function folderContainsActive(node: FolderNode): boolean {
  const activeId = state.project?._id;
  if (!activeId) return false;
  return node.children.some(c => c.kind === 'project' ? c.project._id === activeId : folderContainsActive(c));
}

// ─── Rendering ──────────────────────────────────────────────────────────────

/** Zuordnung gerenderter <li>-Elemente zu ihrem Baum-Knoten (für Drag&Drop-Auswertung). */
const nodeByEl = new WeakMap<HTMLElement, TreeNode>();

/** Verzögerung, nach der ein zugeklappter Ordner beim Darüber-Ziehen aufklappt. */
const DRAG_HOVER_EXPAND_MS = 600;

interface RenderCtx {
  /** Owner-Gruppe, zu der die Einträge gehören */
  ownerKey: string;
  /** Drag&Drop aktiv (nur bei manueller Sortierung) */
  dragEnabled: boolean;
  /** Linke Grund-Einrückung in Pixel (Ebene 0) */
  baseIndent: number;
}

function createProjectItem(p: ProjectDoc, displayName: string, indentPx: number): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'project-item' + (p._id === state.project?._id ? ' active' : '');
  li.dataset.id = p._id;
  li.style.paddingLeft = `${indentPx}px`;
  // Voller Pfad als Tooltip, wenn nur das letzte Segment angezeigt wird
  if (displayName !== p.title) li.title = p.title;

  const nameSpan = document.createElement('span');
  nameSpan.className = 'project-name';
  nameSpan.textContent = displayName;
  nameSpan.addEventListener('click', () => openProject(p.slug || p._id));
  li.appendChild(nameSpan);

  if (state.projects.length > 1) {
    const delBtn = document.createElement('button');
    delBtn.className = 'project-delete-btn';
    delBtn.textContent = '×';
    delBtn.title = 'Projekt löschen';
    delBtn.addEventListener('click', (e: Event) => {
      e.stopPropagation();
      toastConfirm(`Projekt "${p.title}" löschen?`).then(ok => { if (ok) deleteProject(p._id); });
    });
    li.appendChild(delBtn);
  }

  return li;
}

/** Erzeugt einen virtuellen Ordner inkl. seiner (rekursiv gerenderten) Kinder. */
function createFolderItem(node: FolderNode, ctx: RenderCtx, level: number): HTMLLIElement {
  const expanded = isFolderExpanded(ctx.ownerKey, node.path);
  const containsActive = folderContainsActive(node);

  const li = document.createElement('li');
  li.className = 'project-folder'
    + (expanded ? ' project-folder--expanded' : '')
    + (containsActive ? ' project-folder--has-active' : '');
  li.dataset.folderPath = node.path;

  const header = document.createElement('div');
  header.className = 'project-folder-header';
  header.style.paddingLeft = `${ctx.baseIndent + level * INDENT_STEP}px`;
  header.title = node.path;
  header.addEventListener('click', () => toggleFolder(ctx.ownerKey, node.path));

  // Beim Darüber-Ziehen aufklappen, damit man in zugeklappte Ordner ablegen kann.
  // Kein Re-Render (würde den laufenden Drag zerstören) – nur Klasse + Persistenz.
  let hoverTimer: ReturnType<typeof setTimeout> | null = null;
  const startHover = () => {
    if (!Sortable.active || li.classList.contains('project-folder--expanded')) return;
    if (hoverTimer) clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      li.classList.add('project-folder--expanded');
      collapsedFolders.delete(folderKey(ctx.ownerKey, node.path));
      saveCollapsedFolders();
    }, DRAG_HOVER_EXPAND_MS);
  };
  const stopHover = () => { if (hoverTimer) { clearTimeout(hoverTimer); hoverTimer = null; } };
  header.addEventListener('dragenter', startHover);
  header.addEventListener('mouseenter', startHover);
  header.addEventListener('dragleave', stopHover);
  header.addEventListener('mouseleave', stopHover);

  const toggle = document.createElement('span');
  toggle.className = 'folder-toggle';
  toggle.textContent = expanded ? '▼' : '▶';
  header.appendChild(toggle);

  const icon = document.createElement('span');
  icon.className = 'folder-icon';
  icon.innerHTML = expanded
    ? '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M1.5 4.5v8h11l2-5.5H4l-2 5.5"/><path d="M1.5 4.5V3h4l1.5 1.5H11V6"/></svg>'
    : '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"><path d="M1.5 3h4l1.5 1.5h7.5v8h-13z"/></svg>';
  header.appendChild(icon);

  const name = document.createElement('span');
  name.className = 'folder-name';
  name.textContent = node.name;
  header.appendChild(name);

  const count = document.createElement('span');
  count.className = 'folder-count';
  count.textContent = String(node.projectCount);
  header.appendChild(count);

  li.appendChild(header);

  const childrenUl = document.createElement('ul');
  childrenUl.className = 'project-folder-children';
  childrenUl.dataset.owner = ctx.ownerKey;
  childrenUl.dataset.folderPath = node.path;
  renderTreeNodes(childrenUl, node.children, ctx, level + 1);
  li.appendChild(childrenUl);

  // Drag&Drop: gleiche Gruppe wie alle anderen Listen → Projekte/Ordner können
  // in andere Ordner gezogen werden (Umbenennung nach Rückfrage, siehe handleDrop)
  createTreeSortable(childrenUl, ctx.dragEnabled);

  nodeByEl.set(li, node);
  return li;
}

function renderTreeNodes(container: HTMLElement, nodes: TreeNode[], ctx: RenderCtx, level: number): void {
  for (const node of nodes) {
    if (node.kind === 'project') {
      const li = createProjectItem(node.project, node.name, ctx.baseIndent + level * INDENT_STEP);
      nodeByEl.set(li, node);
      container.appendChild(li);
    } else {
      container.appendChild(createFolderItem(node, ctx, level));
    }
  }
}

/**
 * Legt eine SortableJS-Instanz für eine Projektliste (Top-Level einer
 * Owner-Gruppe oder Ordner-Inhalt) an. Alle Listen teilen sich eine Gruppe,
 * damit Einträge zwischen Ordnern und Owner-Gruppen gezogen werden können.
 * Verschachtelte Sortables funktionieren, weil SortableJS das innerste Ziel
 * zuerst greift (fallbackOnBody/swapThreshold wie im offiziellen Nested-Beispiel).
 */
function createTreeSortable(el: HTMLElement, dragEnabled: boolean): void {
  const sortable = Sortable.create(el, {
    group: dragEnabled ? 'sidebar-projects' : { name: 'sidebar-projects-disabled', pull: false, put: false },
    animation: 150,
    delay: 400,
    delayOnTouchOnly: true,
    touchStartThreshold: 5,
    fallbackOnBody: true,
    swapThreshold: 0.65,
    draggable: dragEnabled ? '.project-item, .project-folder' : '.project-item-never',
    ghostClass: 'sidebar-drag-ghost',
    async onEnd(evt) {
      if (!dragEnabled) return;
      await handleDrop(evt);
    },
  });
  sortableInstances.push(sortable);
}

/**
 * Wertet einen abgeschlossenen Drag aus:
 * - gleiche Liste → nur Reihenfolge speichern
 * - andere Liste → Ordnerwechsel (Umbenennung nach Rückfrage) und/oder Owner-Wechsel
 * Bei "Nein" oder Fehler wird aus dem unveränderten State neu gerendert, der
 * Eintrag springt also an seine alte Position zurück.
 */
async function handleDrop(evt: SortableEvent): Promise<void> {
  const item = evt.item as HTMLElement;
  const from = evt.from as HTMLElement;
  const to = evt.to as HTMLElement;

  // Reihenfolge sofort sichern – ein späteres Re-Render verwirft den DOM-Zustand
  const orderIds = readDomOrderIds();

  if (from === to) {
    await persistProjectOrder(orderIds);
    return;
  }

  const node = nodeByEl.get(item);
  if (!node) {
    renderProjectList();
    return;
  }

  const targetPath = to.dataset.folderPath ?? '';
  const sourceOwner = from.dataset.owner ?? UNASSIGNED;
  const targetOwner = to.dataset.owner ?? UNASSIGNED;
  const ownerChanged = sourceOwner !== targetOwner;

  const plan = planProjectMove(node, targetPath);
  if (!plan) {
    toast.error('Ein Ordner kann nicht in sich selbst verschoben werden');
    renderProjectList();
    return;
  }

  if (plan.renames.length > 0) {
    const ok = await toastConfirm(describeMove(node, plan, targetPath));
    if (!ok) {
      // Zurückschubsen: Re-Render aus unverändertem State
      renderProjectList();
      return;
    }
  } else if (!ownerChanged) {
    // Weder Titel noch Owner ändern sich (z.B. Self-Projekt in eigenen Ordner) → nur Reihenfolge
    await persistProjectOrder(orderIds);
    return;
  }

  await applyMove(plan, ownerChanged ? (targetOwner === UNASSIGNED ? null : targetOwner) : undefined, orderIds);
}

/** Text für die Rückfrage vor dem Umbenennen. */
function describeMove(node: TreeNode, plan: MovePlan, targetPath: string): string {
  const target = targetPath || 'oberste Ebene';
  if (node.kind === 'project') {
    const r = plan.renames[0];
    return `Projekt "${r.project.title}" wird in "${r.newTitle}" umbenannt. Fortfahren?`;
  }
  const example = plan.renames[0];
  const n = plan.renames.length;
  return `Ordner "${node.path}" nach "${target}" verschieben? `
    + `${n} ${n === 1 ? 'Projekt wird' : 'Projekte werden'} umbenannt, z.B. "${example.project.title}" → "${example.newTitle}".`;
}

/**
 * Führt einen geplanten Move aus: Titel (Prefix) und/oder Owner der betroffenen
 * Projekte per PUT ändern, dann Reihenfolge speichern und Liste neu laden.
 * `newOwner === undefined` bedeutet: Owner nicht anfassen.
 */
async function applyMove(plan: MovePlan, newOwner: string | null | undefined, orderIds: string[]): Promise<void> {
  const renameById = new Map(plan.renames.map(r => [r.project._id, r.newTitle]));
  try {
    for (const project of plan.affected) {
      const newTitle = renameById.get(project._id);
      if (newTitle === undefined && newOwner === undefined) continue;
      // include_archived, damit beim PUT keine archivierten Tasks verloren gehen
      const fresh = await api.get<ProjectDoc>(`/api/projects/${project._id}?include_archived=true`);
      if (newTitle !== undefined) fresh.title = newTitle;
      if (newOwner !== undefined) fresh.owner = newOwner;
      const updated = await api.put<ProjectDoc>(`/api/projects/${project._id}`, fresh);
      if (state.project?._id === project._id) {
        // Aktives Projekt: Titel im Header aktualisieren (Slug bleibt, URL unverändert)
        state.project.title = updated.title;
        state.project.owner = updated.owner;
        updateProjectTitle();
      }
    }
    if (orderIds.length > 0) {
      await api.post('/api/projects/reorder', { ids: orderIds });
    }
    await loadProjects();
    if (plan.renames.length === 1) {
      toast.success(`Projekt umbenannt zu "${plan.renames[0].newTitle}"`);
    } else if (plan.renames.length > 1) {
      toast.success(`${plan.renames.length} Projekte umbenannt`);
    } else {
      toast.success(`${plan.affected.length === 1 ? `"${plan.affected[0].title}"` : `${plan.affected.length} Projekte`} → ${newOwner ?? 'Nicht zugeordnet'}`);
    }
  } catch (err) {
    console.error('Move project failed:', err);
    toast.error('Verschieben fehlgeschlagen');
    await loadProjects();
  }
}

export function renderProjectList(): void {
  const list = document.getElementById('project-list');
  if (!list) return;
  list.innerHTML = '';

  // Sidebar-Header (Suche + Sort) sicherstellen
  initSidebarHeader();

  // Ordner des aktiven Projekts ggf. aufklappen (nur beim Projektwechsel)
  ensureActiveProjectVisible();

  // Suche + Sort auf die globale Projektliste anwenden
  const visibleProjects = sortProjects(filterProjects(state.projects));

  // Clear-Button-Sichtbarkeit aktualisieren
  const clearBtn = document.querySelector('#sidebar-search-wrap .absolute') as HTMLElement | null;
  if (clearBtn) clearBtn.style.display = currentSearch ? 'block' : 'none';

  // Drag & Drop nur bei Custom-Sortierung
  const dragEnabled = currentSort === 'custom';

  // Cleanup alte SortableJS-Instanzen
  for (const s of sortableInstances) s.destroy();
  sortableInstances = [];

  // Gruppen auf Basis der gefilterten/sortierten Projekte aufbauen
  const groups = new Map<string, ProjectDoc[]>();
  for (const p of visibleProjects) {
    const key = p.owner || UNASSIGNED;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(p);
  }

  // Alle bekannten User als mögliche Gruppen anbieten (auch ohne Projekte)
  for (const u of state.allUsers) {
    if (!groups.has(u.display_name)) groups.set(u.display_name, []);
  }
  const keys = sortedGroupKeys(groups);

  // Wenn nur eine Gruppe oder gar keine User → flache Liste (mit Ordnern)
  if (keys.length <= 1 && state.allUsers.length <= 1) {
    const ownerKey = keys[0] || UNASSIGNED;
    const projects = groups.get(ownerKey) || visibleProjects;
    renderTreeNodes(list, buildProjectTree(projects), { ownerKey, dragEnabled, baseIndent: 16 }, 0);
    list.dataset.owner = ownerKey;
    createTreeSortable(list, dragEnabled);
    return;
  }

  for (const key of keys) {
    const projects = groups.get(key) || [];
    const expanded = isExpanded(key);
    const displayName = key === UNASSIGNED ? 'Nicht zugeordnet' : key;

    const groupEl = document.createElement('li');
    groupEl.className = 'owner-group' + (expanded ? ' owner-group--expanded' : '');
    groupEl.dataset.owner = key;

    // Header
    const header = document.createElement('div');
    header.className = 'owner-group-header';
    header.addEventListener('click', () => toggleGroup(key));

    const toggle = document.createElement('span');
    toggle.className = 'owner-toggle';
    toggle.textContent = expanded ? '▼' : '▶';
    header.appendChild(toggle);

    const name = document.createElement('span');
    name.className = 'owner-name';
    name.textContent = displayName;
    header.appendChild(name);

    const count = document.createElement('span');
    count.className = 'owner-count';
    count.textContent = String(projects.length);
    header.appendChild(count);

    groupEl.appendChild(header);

    // Project-Liste (aufklappbar) – als Baum mit virtuellen Ordnern
    const projectsUl = document.createElement('ul');
    projectsUl.className = 'owner-projects';
    projectsUl.dataset.owner = key;
    renderTreeNodes(projectsUl, buildProjectTree(projects), { ownerKey: key, dragEnabled, baseIndent: 30 }, 0);

    groupEl.appendChild(projectsUl);
    list.appendChild(groupEl);

    // SortableJS: Reihenfolge, Ordnerwechsel und Owner-Wechsel (siehe handleDrop)
    createTreeSortable(projectsUl, dragEnabled);
  }
}

export function updateProjectTitle(): void {
  const el = document.getElementById('project-title');
  if (el) el.textContent = state.project?.title || '';
}
