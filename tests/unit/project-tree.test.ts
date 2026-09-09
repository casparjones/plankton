// Unit-Tests für die virtuelle Ordner-Logik der Sidebar (reine Funktion, kein DOM).
// Ausführen: npm run test:unit

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectTree, splitProjectPath, type TreeNode } from '../../src/frontend/components/project-tree.ts';

// Minimales Projekt-Objekt – nur die Felder, die der Baum braucht
function p(title: string, id = title): any {
  return { _id: id, title, slug: '', owner: null, columns: [], users: [], tasks: [] };
}

/** Kompakte Darstellung des Baums zum Vergleichen: Ordner als "name/[...]", Projekte als "name". */
function shape(nodes: TreeNode[]): any[] {
  return nodes.map(n => n.kind === 'folder'
    ? { folder: n.name, children: shape(n.children) }
    : n.name);
}

test('splitProjectPath: trimmt Segmente und ignoriert leere', () => {
  assert.deepEqual(splitProjectPath('my/server/xyz/foo'), ['my', 'server', 'xyz', 'foo']);
  assert.deepEqual(splitProjectPath(' a / b '), ['a', 'b']);
  assert.deepEqual(splitProjectPath('a//b/'), ['a', 'b']);
  assert.deepEqual(splitProjectPath('plain'), ['plain']);
  // Nur Slashes → Titel bleibt als Ganzes erhalten
  assert.deepEqual(splitProjectPath('/'), ['/']);
});

test('Projekte ohne Slash bleiben flach', () => {
  const tree = buildProjectTree([p('alpha'), p('beta')]);
  assert.deepEqual(shape(tree), ['alpha', 'beta']);
});

test('Pfad wird zu verschachtelten Ordnern, letztes Segment ist Anzeigename', () => {
  const tree = buildProjectTree([p('my/server/xyz/foo')]);
  assert.deepEqual(shape(tree), [
    { folder: 'my', children: [
      { folder: 'server', children: [
        { folder: 'xyz', children: ['foo'] },
      ] },
    ] },
  ]);
  // Ordner kennen ihren vollen Pfad (für Persistenz des Auf/Zu-Zustands)
  const my = tree[0] as Extract<TreeNode, { kind: 'folder' }>;
  assert.equal(my.path, 'my');
  const server = my.children[0] as Extract<TreeNode, { kind: 'folder' }>;
  assert.equal(server.path, 'my/server');
});

test('Kollision: Projekt "test" wandert in Ordner "test" und steht dort immer zuerst', () => {
  // Eingabe absichtlich so sortiert, dass "test" NACH "test/untertest" kommt
  const tree = buildProjectTree([p('test/untertest'), p('test/aaa'), p('test')]);
  assert.deepEqual(shape(tree), [
    { folder: 'test', children: ['test', 'untertest', 'aaa'] },
  ]);
  // Das Self-Projekt ist als solches markiert und trägt die Projekt-ID
  const folder = tree[0] as Extract<TreeNode, { kind: 'folder' }>;
  const self = folder.children[0];
  assert.equal(self.kind, 'project');
  if (self.kind === 'project') {
    assert.equal(self.project._id, 'test');
    assert.equal(self.isFolderSelf, true);
  }
});

test('Kollision funktioniert auch auf tieferen Ebenen', () => {
  const tree = buildProjectTree([p('a/b/c'), p('a/b'), p('a')]);
  assert.deepEqual(shape(tree), [
    { folder: 'a', children: [
      'a',
      { folder: 'b', children: ['b', 'c'] },
    ] },
  ]);
});

test('Reihenfolge der Eingabe (= eingestellte Sortierung) bleibt erhalten, Ordner an Position des ersten Projekts', () => {
  const tree = buildProjectTree([p('zeta'), p('grp/two'), p('alpha'), p('grp/one')]);
  assert.deepEqual(shape(tree), [
    'zeta',
    { folder: 'grp', children: ['two', 'one'] },
    'alpha',
  ]);
});

test('Ordner zählt alle enthaltenen Projekte rekursiv', () => {
  const tree = buildProjectTree([p('x/a'), p('x/y/b'), p('x/y/c'), p('x')]);
  const x = tree[0] as Extract<TreeNode, { kind: 'folder' }>;
  assert.equal(x.projectCount, 4);
  const y = x.children.find(n => n.kind === 'folder') as Extract<TreeNode, { kind: 'folder' }>;
  assert.equal(y.projectCount, 2);
});

test('Ordner-Namen werden case-sensitiv unterschieden, Whitespace um Slashes ignoriert', () => {
  const tree = buildProjectTree([p('Foo / bar'), p('Foo/baz'), p('foo/qux')]);
  assert.deepEqual(shape(tree), [
    { folder: 'Foo', children: ['bar', 'baz'] },
    { folder: 'foo', children: ['qux'] },
  ]);
});

test('ancestorFolderPaths: Ordnerpfade zum Auto-Aufklappen des aktiven Projekts', async () => {
  const { ancestorFolderPaths } = await import('../../src/frontend/components/project-tree.ts');
  const all = [p('a/b/c'), p('a/b'), p('a'), p('solo')];
  assert.deepEqual(ancestorFolderPaths('a/b/c', all), ['a', 'a/b']);
  // Self-Projekt liegt IM gleichnamigen Ordner → dieser muss mit aufgeklappt werden
  assert.deepEqual(ancestorFolderPaths('a/b', all), ['a', 'a/b']);
  assert.deepEqual(ancestorFolderPaths('a', all), ['a']);
  assert.deepEqual(ancestorFolderPaths('solo', all), []);
});

// ─── Drag & Drop in Ordner: Umbenennungs-Plan ────────────────────────────────

test('planProjectMove: Einzelprojekt in anderen Ordner → letztes Segment bleibt, Prefix wechselt', async () => {
  const { planProjectMove, buildProjectTree } = await import('../../src/frontend/components/project-tree.ts');
  const tree = buildProjectTree([p('a/x'), p('b/y')]);
  const a = tree[0] as Extract<TreeNode, { kind: 'folder' }>;
  const x = a.children[0];
  const plan = planProjectMove(x, 'b');
  assert.ok(plan);
  assert.deepEqual(plan!.renames.map(r => [r.project.title, r.newTitle]), [['a/x', 'b/x']]);
  assert.equal(plan!.affected.length, 1);
});

test('planProjectMove: auf oberste Ebene (leerer Pfad) und in tiefen Ordner', async () => {
  const { planProjectMove } = await import('../../src/frontend/components/project-tree.ts');
  const node: TreeNode = { kind: 'project', name: 'x', project: p('a/x'), isFolderSelf: false };
  assert.deepEqual(planProjectMove(node, '')!.renames.map(r => r.newTitle), ['x']);
  assert.deepEqual(planProjectMove(node, 'b/c')!.renames.map(r => r.newTitle), ['b/c/x']);
});

test('planProjectMove: Self-Projekt in seinen eigenen Ordner → keine Umbenennung', async () => {
  const { planProjectMove, buildProjectTree } = await import('../../src/frontend/components/project-tree.ts');
  const tree = buildProjectTree([p('test'), p('test/sub')]);
  const folder = tree[0] as Extract<TreeNode, { kind: 'folder' }>;
  const self = folder.children[0];
  const plan = planProjectMove(self, 'test');
  assert.ok(plan);
  assert.deepEqual(plan!.renames, []);
  assert.equal(plan!.affected.length, 1);
});

test('planProjectMove: ganzer Ordner → alle enthaltenen Projekte bekommen neuen Prefix, Ordnername bleibt', async () => {
  const { planProjectMove, buildProjectTree } = await import('../../src/frontend/components/project-tree.ts');
  const tree = buildProjectTree([p('a/sub'), p('a/sub/p'), p('a/sub/q/r'), p('b/z')]);
  const a = tree[0] as Extract<TreeNode, { kind: 'folder' }>;
  const sub = a.children[0] as Extract<TreeNode, { kind: 'folder' }>;
  assert.equal(sub.path, 'a/sub');
  const plan = planProjectMove(sub, 'b');
  assert.ok(plan);
  assert.deepEqual(plan!.renames.map(r => r.newTitle).sort(), ['b/sub', 'b/sub/p', 'b/sub/q/r']);
  assert.equal(plan!.affected.length, 3);
  // Auf oberste Ebene: Ordner wird Top-Level-Ordner
  assert.deepEqual(planProjectMove(sub, '')!.renames.map(r => r.newTitle).sort(), ['sub', 'sub/p', 'sub/q/r']);
});

test('planProjectMove: Ordner in sich selbst oder Unterordner → null (ungültig)', async () => {
  const { planProjectMove, buildProjectTree } = await import('../../src/frontend/components/project-tree.ts');
  const tree = buildProjectTree([p('a/x'), p('a/sub/y')]);
  const a = tree[0] as Extract<TreeNode, { kind: 'folder' }>;
  assert.equal(planProjectMove(a, 'a'), null);
  assert.equal(planProjectMove(a, 'a/sub'), null);
  // Gleichnamiger, aber anderer Ordner ist erlaubt ("ab" ist kein Unterordner von "a")
  assert.ok(planProjectMove(a, 'ab'));
});
