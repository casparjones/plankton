import { test, expect, Page, Locator } from '@playwright/test'

// ─── Sidebar: virtuelle Ordner für Projekte mit "/" im Titel ────────────────
//
// Legt über die REST-API Projekte mit Slash-Pfaden an und prüft, dass die
// Sidebar sie als Verzeichnisbaum darstellt (inkl. Kollisionsregel
// "test" + "test/untertest" → Projekt "test" als erstes Kind im Ordner "test").

const USERNAME = process.env.PLANKTON_USER || 'admin'
const PASSWORD = process.env.PLANKTON_PASS || 'admin'

// Eindeutiger Präfix pro Test, damit Tests weder untereinander noch mit
// bestehenden Projekten auf der Instanz kollidieren
function uniqueRun(): string {
  return `e2efold${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

async function dismissPasswordChangeModal(page: Page): Promise<void> {
  await page.waitForTimeout(150)
  await page.evaluate(() => {
    const modal = document.getElementById('password-modal') as HTMLElement
    if (modal) {
      modal.dataset.force = ''
      modal.classList.remove('open')
      modal.style.pointerEvents = 'none'
      modal.style.zIndex = '-1'
    }
  })
  await page.waitForTimeout(150)
}

async function tryLogin(page: Page): Promise<boolean> {
  await page.goto('/')
  const loginForm = page.locator('form')
  try {
    await loginForm.waitFor({ timeout: 10000 })
  } catch {
    return true
  }
  await page.locator('input[type="text"]').fill(USERNAME)
  await page.locator('input[type="password"]').fill(PASSWORD)
  await page.locator('button[type="submit"]').click()
  try {
    await page.waitForSelector('#board', { timeout: 10000 })
    return true
  } catch {
    return false
  }
}

/** Legt ein Projekt über den im Browser eingeloggten API-Client an (nutzt dessen Auth). */
async function createProjectViaApp(page: Page, title: string): Promise<string> {
  return page.evaluate(async (t) => {
    // @ts-ignore – globaler Helper aus main.ts (falls vorhanden) sonst fetch mit Token
    const token = localStorage.getItem('plankton_token') || localStorage.getItem('token') || ''
    const payload = {
      _id: '', slug: '', owner: null, title: t, users: [], tasks: [],
      columns: [
        { id: crypto.randomUUID(), title: 'Todo', order: 0, color: '#90CAF9', hidden: false, slug: '', locked: false },
        { id: crypto.randomUUID(), title: 'Done', order: 1, color: '#A5D6A7', hidden: false, slug: '', locked: false },
      ],
    }
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      credentials: 'include',
      body: JSON.stringify(payload),
    })
    if (!res.ok) throw new Error(`create failed: ${res.status} ${await res.text()}`)
    const doc = await res.json()
    return doc._id as string
  }, title)
}

async function deleteProjectViaApp(page: Page, id: string): Promise<void> {
  await page.evaluate(async (pid) => {
    const token = localStorage.getItem('plankton_token') || localStorage.getItem('token') || ''
    await fetch(`/api/projects/${pid}`, {
      method: 'DELETE',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: 'include',
    })
  }, id)
}

/** Sortierung über das Dropdown umstellen. */
async function setSort(page: Page, mode: string): Promise<void> {
  await page.locator('[data-sort-toggle]').click()
  await page.locator(`[data-sort-option="${mode}"]`).click()
}

/**
 * Klappt die Owner-Gruppe auf, in der der Ordner liegt (nur eigene Gruppe ist
 * standardmäßig offen; API-erstellte Projekte landen unter "Nicht zugeordnet").
 */
async function ensureOwnerGroupExpanded(page: Page, folderPath: string): Promise<void> {
  const group = page.locator('#project-list .owner-group', {
    has: page.locator(`.project-folder[data-folder-path="${folderPath}"]`),
  })
  if ((await group.count()) === 0) return
  const cls = (await group.first().getAttribute('class')) || ''
  if (!cls.includes('owner-group--expanded')) {
    await group.first().locator('> .owner-group-header').click()
  }
}

/** Sidebar bei mobilem Viewport ausklappen. */
async function ensureSidebarVisible(page: Page): Promise<void> {
  const toggle = page.locator('.sidebar-toggle')
  if (!(await toggle.isVisible().catch(() => false))) return // Desktop: Sidebar immer da
  // Off-Canvas-Sidebar gilt für Playwright als "visible" → Klasse prüfen
  const cls = (await page.locator('aside.sidebar').getAttribute('class')) || ''
  if (!cls.includes('sidebar-open')) {
    await toggle.click()
    await page.waitForTimeout(300)
  }
}

/**
 * Zieht ein Element per Maus (SortableJS nutzt auf Desktop natives HTML5-DnD,
 * Chromium erzeugt aus den Mausbewegungen dragstart/dragover/drop).
 */
async function dragOnto(page: Page, source: Locator, target: Locator): Promise<void> {
  const sb = await source.boundingBox()
  const tb = await target.boundingBox()
  if (!sb || !tb) throw new Error('drag: bounding box fehlt')
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height / 2)
  await page.mouse.down()
  await page.mouse.move(sb.x + sb.width / 2 + 6, sb.y + sb.height / 2 + 6, { steps: 4 })
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height * 0.7, { steps: 15 })
  await page.waitForTimeout(120)
  await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height * 0.8, { steps: 4 })
  await page.waitForTimeout(120)
  await page.mouse.up()
}

/** Titel eines Projekts frisch vom Server lesen. */
async function fetchProjectTitle(page: Page, id: string): Promise<string> {
  return page.evaluate(async (pid) => {
    const res = await fetch(`/api/projects/${pid}`, { credentials: 'include' })
    const doc = await res.json()
    return doc.title as string
  }, id)
}

test.describe('Sidebar – virtuelle Ordner', () => {
  const created: string[] = []

  test.afterEach(async ({ page }) => {
    for (const id of created.splice(0)) {
      await deleteProjectViaApp(page, id).catch(() => {})
    }
  })

  test('01 – Slash-Pfade werden als Ordnerbaum dargestellt, Kollision landet im Ordner an erster Stelle', async ({ page }) => {
    const RUN = uniqueRun()
    const loggedIn = await tryLogin(page)
    if (!loggedIn) { test.skip(); return }
    await dismissPasswordChangeModal(page)

    // Reihenfolge absichtlich so, dass die A→Z-Sortierung greifen muss
    created.push(await createProjectViaApp(page, `${RUN}/zeta`))
    created.push(await createProjectViaApp(page, `${RUN}/alpha/deep`))
    created.push(await createProjectViaApp(page, `${RUN}`))          // kollidiert mit Ordner RUN
    created.push(await createProjectViaApp(page, `${RUN}/beta`))

    // Neu laden, damit die Sidebar den kompletten Stand kennt
    await page.reload()
    await page.waitForSelector('#project-list', { timeout: 15000 })
    await dismissPasswordChangeModal(page)
    await ensureSidebarVisible(page)
    await setSort(page, 'alpha-asc')
    await ensureOwnerGroupExpanded(page, RUN)

    // Ordner "RUN" existiert und zählt 4 Projekte
    const folder = page.locator(`#project-list .project-folder[data-folder-path="${RUN}"]`)
    await expect(folder).toBeVisible({ timeout: 10000 })
    await expect(folder.locator('> .project-folder-header .folder-name')).toHaveText(RUN)
    await expect(folder.locator('> .project-folder-header .folder-count')).toHaveText('4')

    // Ordner ggf. aufklappen (Zustand aus localStorage könnte "zu" sein)
    if (!(await folder.locator('> .project-folder-children').isVisible())) {
      await folder.locator('> .project-folder-header').click()
    }

    // Direkte Kinder in Reihenfolge: Self-Projekt "RUN" zuerst, dann alpha (Ordner), beta, zeta
    const children = folder.locator('> .project-folder-children > li')
    await expect(children).toHaveCount(4)
    await expect(children.nth(0)).toHaveClass(/project-item/)
    await expect(children.nth(0).locator('.project-name')).toHaveText(RUN)
    await expect(children.nth(1)).toHaveClass(/project-folder/)
    await expect(children.nth(1).locator('> .project-folder-header .folder-name')).toHaveText('alpha')
    await expect(children.nth(2).locator('.project-name')).toHaveText('beta')
    await expect(children.nth(3).locator('.project-name')).toHaveText('zeta')

    // Verschachtelter Ordner "alpha" enthält "deep" (nur letztes Segment als Name, voller Pfad als Tooltip)
    const alpha = children.nth(1)
    if (!(await alpha.locator('> .project-folder-children').isVisible())) {
      await alpha.locator('> .project-folder-header').click()
    }
    const deep = alpha.locator('> .project-folder-children > .project-item')
    await expect(deep).toHaveCount(1)
    await expect(deep.locator('.project-name')).toHaveText('deep')
    await expect(deep).toHaveAttribute('title', `${RUN}/alpha/deep`)

    // Der volle Titel mit Slashes taucht nirgends als Anzeigename auf
    await expect(page.locator('#project-list .project-name', { hasText: `${RUN}/` })).toHaveCount(0)
  })

  test('02 – Z→A kehrt die Reihenfolge der Geschwister um, Self-Projekt bleibt zuerst', async ({ page }) => {
    const RUN = uniqueRun()
    const loggedIn = await tryLogin(page)
    if (!loggedIn) { test.skip(); return }
    await dismissPasswordChangeModal(page)

    created.push(await createProjectViaApp(page, `${RUN}/beta`))
    created.push(await createProjectViaApp(page, `${RUN}`))
    created.push(await createProjectViaApp(page, `${RUN}/zeta`))

    await page.reload()
    await page.waitForSelector('#project-list', { timeout: 15000 })
    await dismissPasswordChangeModal(page)
    await ensureSidebarVisible(page)
    await setSort(page, 'alpha-desc')
    await ensureOwnerGroupExpanded(page, RUN)

    const folder = page.locator(`#project-list .project-folder[data-folder-path="${RUN}"]`)
    await expect(folder).toBeVisible({ timeout: 10000 })
    if (!(await folder.locator('> .project-folder-children').isVisible())) {
      await folder.locator('> .project-folder-header').click()
    }
    const names = folder.locator('> .project-folder-children > .project-item .project-name')
    await expect(names).toHaveText([RUN, 'zeta', 'beta'])
  })

  test('03 – Ordner zuklappen versteckt Kinder und überlebt Reload', async ({ page }) => {
    const RUN = uniqueRun()
    const loggedIn = await tryLogin(page)
    if (!loggedIn) { test.skip(); return }
    await dismissPasswordChangeModal(page)

    created.push(await createProjectViaApp(page, `${RUN}/one`))
    created.push(await createProjectViaApp(page, `${RUN}/two`))

    await page.reload()
    await page.waitForSelector('#project-list', { timeout: 15000 })
    await dismissPasswordChangeModal(page)
    await ensureSidebarVisible(page)
    await ensureOwnerGroupExpanded(page, RUN)

    const folder = page.locator(`#project-list .project-folder[data-folder-path="${RUN}"]`)
    await expect(folder).toBeVisible({ timeout: 10000 })
    const children = folder.locator('> .project-folder-children')
    if (!(await children.isVisible())) await folder.locator('> .project-folder-header').click()
    await expect(children).toBeVisible()

    // Zuklappen
    await folder.locator('> .project-folder-header').click()
    await expect(children).toBeHidden()

    // Reload → bleibt zu
    await page.reload()
    await page.waitForSelector('#project-list', { timeout: 15000 })
    await dismissPasswordChangeModal(page)
    await ensureSidebarVisible(page)
    await ensureOwnerGroupExpanded(page, RUN)
    const folderAfter = page.locator(`#project-list .project-folder[data-folder-path="${RUN}"]`)
    await expect(folderAfter).toBeVisible({ timeout: 10000 })
    await expect(folderAfter.locator('> .project-folder-children')).toBeHidden()

    // Suche klappt alles auf
    await page.locator('#sidebar-search-toggle').click()
    await page.locator('#sidebar-search-input').fill('two')
    await expect(folderAfter.locator('> .project-folder-children')).toBeVisible()
    await expect(folderAfter.locator('.project-name')).toHaveText(['two'])
  })
  test('04 – Projekt per Drag & Drop in anderen Ordner: Nein springt zurück, Ja benennt um', async ({ page }) => {
    test.skip(test.info().project.name !== 'desktop-chromium', 'Drag & Drop nur auf Desktop (Maus)')
    const RUN = uniqueRun()
    const loggedIn = await tryLogin(page)
    if (!loggedIn) { test.skip(); return }
    await dismissPasswordChangeModal(page)

    const moverId = await createProjectViaApp(page, `${RUN}/src/mover`)
    created.push(moverId)
    created.push(await createProjectViaApp(page, `${RUN}/dst/keep`))

    await page.reload()
    await page.waitForSelector('#project-list', { timeout: 15000 })
    await dismissPasswordChangeModal(page)
    await ensureSidebarVisible(page)
    await setSort(page, 'custom') // Drag & Drop nur bei manueller Sortierung
    await ensureOwnerGroupExpanded(page, RUN)

    const root = page.locator(`#project-list .project-folder[data-folder-path="${RUN}"]`)
    await expect(root).toBeVisible({ timeout: 10000 })
    // Alle drei Ordner sicher aufklappen
    for (const path of [RUN, `${RUN}/src`, `${RUN}/dst`]) {
      const f = page.locator(`#project-list .project-folder[data-folder-path="${path}"]`)
      if (!(await f.locator('> .project-folder-children').isVisible())) {
        await f.locator('> .project-folder-header').click()
      }
    }

    const srcList = page.locator(`#project-list .project-folder-children[data-folder-path="${RUN}/src"]`)
    const dstList = page.locator(`#project-list .project-folder-children[data-folder-path="${RUN}/dst"]`)
    const mover = srcList.locator('> .project-item', { hasText: 'mover' })
    const keep = dstList.locator('> .project-item', { hasText: 'keep' })
    await expect(mover).toBeVisible()
    await expect(keep).toBeVisible()

    // 1) Ziehen → Rückfrage → Nein → zurück an die alte Stelle, Titel unverändert
    await dragOnto(page, mover, keep)
    const confirm = page.locator('.toast-confirm')
    await expect(confirm).toBeVisible({ timeout: 5000 })
    await expect(confirm).toContainText(`${RUN}/dst/mover`)
    await confirm.locator('.toast-confirm-no').click()
    await expect(confirm).toBeHidden({ timeout: 5000 })
    await expect(srcList.locator('> .project-item', { hasText: 'mover' })).toHaveCount(1)
    await expect(dstList.locator('> .project-item', { hasText: 'mover' })).toHaveCount(0)
    expect(await fetchProjectTitle(page, moverId)).toBe(`${RUN}/src/mover`)

    // 2) Ziehen → Rückfrage → Ja → Projekt umbenannt und im Zielordner
    await dragOnto(page, srcList.locator('> .project-item', { hasText: 'mover' }), keep)
    await expect(confirm).toBeVisible({ timeout: 5000 })
    await confirm.locator('.toast-confirm-yes').click()
    await expect(dstList.locator('> .project-item', { hasText: 'mover' })).toHaveCount(1, { timeout: 10000 })
    await expect(dstList.locator('> .project-item', { hasText: 'mover' })).toHaveAttribute('title', `${RUN}/dst/mover`)
    // Quellordner ist leer → verschwindet
    await expect(page.locator(`#project-list .project-folder[data-folder-path="${RUN}/src"]`)).toHaveCount(0)
    expect(await fetchProjectTitle(page, moverId)).toBe(`${RUN}/dst/mover`)
  })
})
