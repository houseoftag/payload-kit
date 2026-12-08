// Runtime smoke test against the BUILT dist — asserts the refactored single route map
// reproduces the original twincedars behavior (link href, preview path, relationTo).
import assert from 'node:assert/strict'
import {
  defineRoutes,
  linkField,
  resolveLinks,
  createPreview,
  mediaCollection,
  withRowLabels,
  formatSlug,
  deriveSlug,
  slugField,
} from '../dist/index.js'
import {
  hasRole,
  isAuthenticated,
  isAdmin,
  isAdminOrEditor,
  isAdminFieldLevel,
  isAdminUser,
  anyone,
} from '../dist/access/index.js'

const routes = defineRoutes({
  trailingSlash: true,
  routes: {
    pages: { prefix: '', rootSlug: 'home', rootPath: '/' },
    news: { prefix: '/news', label: 'News post' },
    events: { prefix: '/events', label: 'Event' },
    programs: { prefix: '/program', label: 'Program' },
    locations: { prefix: '/locations', label: 'Location' },
    galleries: { prefix: '/photos', label: 'Gallery' },
  },
})

// --- href: matches twincedars docHref exactly ---
assert.equal(routes.href('pages', 'home'), '/', 'pages/home → /')
assert.equal(routes.href('pages', 'about'), '/about/', 'pages/about → /about/')
assert.equal(routes.href('pages', 'about/history'), '/about/history/', 'nested page slug survives')
assert.equal(routes.href('programs', 'camp'), '/program/camp/', 'programs → singular /program/')
assert.equal(routes.href('galleries', 'spring'), '/photos/spring/', 'galleries → /photos/')
assert.equal(routes.href('news', ''), undefined, 'empty slug → undefined (leaves custom href)')
assert.equal(routes.href('unknown', 'x'), undefined, 'non-routable → undefined')
assert.deepEqual([...routes.collections], ['pages', 'news', 'events', 'programs', 'locations', 'galleries'])

// --- linkField: relationTo derived from routes ---
const lf = linkField({ routes })
const rel = lf.find((f) => f.name === 'linkTo')
assert.deepEqual(rel.relationTo, ['pages', 'news', 'events', 'programs', 'locations', 'galleries'])
assert.equal(lf[0].name, 'linkType')
assert.equal(lf.find((f) => f.name === 'newTab').type, 'checkbox')

// extraLinkTypes + overrides
const lf2 = linkField({
  routes,
  extraLinkTypes: [{ label: 'Anchor', value: 'anchor' }],
  overrides: { href: { label: 'URL or anchor' } },
})
assert.equal(lf2[0].options.length, 3, 'extra link type appended')
assert.equal(lf2.find((f) => f.name === 'href').label, 'URL or anchor', 'override applied')

// --- resolveLinks: polymorphic + legacy shapes, mutates in place ---
const node = {
  cta: { linkTo: { relationTo: 'programs', value: { slug: 'camp' } }, href: '', newTab: true },
  nested: [{ linkTo: { relationTo: 'pages', value: { slug: 'home' } }, href: '' }],
  legacy: { linkTo: { slug: 'about' }, href: '' }, // legacy single-collection (root) shape
  custom: { href: 'https://example.com' }, // no linkTo → left untouched
}
resolveLinks(node, routes)
assert.equal(node.cta.href, '/program/camp/', 'polymorphic resolved')
assert.equal(node.cta.newTab, true, 'newTab untouched')
assert.equal(node.nested[0].href, '/', 'home resolved through array')
assert.equal(node.legacy.href, '/about/', 'legacy root-collection shape resolved')
assert.equal(node.custom.href, 'https://example.com', 'custom href left as-is')

// --- createPreview: path identical to href (single source of truth) ---
process.env.PREVIEW_SECRET = 's3cret'
const preview = createPreview({ routes })
assert.equal(
  preview.generatePreviewPath({ collection: 'programs', slug: 'camp' }),
  '/next/preview?slug=camp&collection=programs&path=%2Fprogram%2Fcamp%2F&previewSecret=s3cret',
)
assert.equal(preview.generatePreviewPath({ collection: 'pages', slug: 'home' }).includes('path=%2F&'), true, 'home preview path = /')
assert.equal(preview.generatePreviewPath({ collection: 'pages', slug: null }), null, 'null slug → null')
const lp = preview.collectionLivePreview('programs')
assert.ok(lp.livePreview && typeof lp.preview === 'function')
assert.equal(lp.livePreview.breakpoints.length, 3)

// --- mediaCollection ---
const media = mediaCollection({ staticDir: '/data/media', sourcePathField: true })
assert.equal(media.slug, 'media')
assert.equal(media.admin.useAsTitle, 'alt')
assert.equal(media.upload.staticDir, '/data/media')
assert.ok(media.fields.some((f) => f.name === 'sourcePath'))
assert.ok(media.fields.some((f) => f.name === 'category'))
const mediaNoCat = mediaCollection({ staticDir: '/x', categories: false })
assert.ok(!mediaNoCat.fields.some((f) => f.name === 'category'), 'categories:false drops the field')
assert.ok(!mediaNoCat.admin.defaultColumns.includes('category'))

// --- withRowLabels: string by default, object with clientProps when provided ---
const blocks = [{ slug: 'hero', fields: [] }, { slug: 'prose', fields: [] }]
const labelledStr = withRowLabels(blocks)
assert.equal(labelledStr[0].admin.components.Label, '@houseoftag/payload-kit/client#BlockRowLabel')
const labelled = withRowLabels(blocks, { clientProps: { typeLabels: { hero: 'Hero' } } })
assert.equal(labelled[0].admin.components.Label.path, '@houseoftag/payload-kit/client')
assert.equal(labelled[0].admin.components.Label.exportName, 'BlockRowLabel')
assert.deepEqual(labelled[0].admin.components.Label.clientProps, { typeLabels: { hero: 'Hero' } })

// trailingSlash:false variant
const noSlash = defineRoutes({ trailingSlash: false, routes: { pages: { prefix: '', rootSlug: 'home' } } })
assert.equal(noSlash.href('pages', 'about'), '/about', 'trailingSlash:false honored')
assert.equal(noSlash.href('pages', 'home'), '/', 'root still /')

// --- access guards: hasRole + the guards built on it ---
const admin = { roles: ['admin'] }
const editor = { roles: ['editor'] }
const both = { roles: ['editor', 'admin'] }
const reqOf = (user) => ({ req: { user } })

assert.equal(hasRole(null, 'admin'), false, 'hasRole: null user')
assert.equal(hasRole(undefined, 'admin'), false, 'hasRole: undefined user')
assert.equal(hasRole('admin', 'admin'), false, 'hasRole: non-object user')
assert.equal(hasRole({}, 'admin'), false, 'hasRole: missing roles field')
assert.equal(hasRole({ roles: 'admin' }, 'admin'), false, 'hasRole: roles must be an array, not a string')
assert.equal(hasRole({ roles: [] }, 'admin'), false, 'hasRole: empty roles array')
assert.equal(hasRole(editor, 'admin'), false, 'hasRole: user without the role')
assert.equal(hasRole(admin, 'admin'), true, 'hasRole: user with the role')
assert.equal(hasRole(both, 'admin'), true, 'hasRole: role found among several')
assert.equal(hasRole(admin, 'Admin'), false, 'hasRole: role match is case-sensitive')
assert.equal(hasRole({ roles: ['custom'] }, 'custom'), true, 'hasRole: any role string')
// Exact match only: a role name that merely contains, starts, or is contained in the wanted role must not pass.
assert.equal(hasRole({ roles: ['administrator'] }, 'admin'), false, 'hasRole: longer role that starts with the wanted role')
assert.equal(hasRole({ roles: ['superadmin'] }, 'admin'), false, 'hasRole: longer role that ends with the wanted role')
assert.equal(hasRole({ roles: ['adm'] }, 'admin'), false, 'hasRole: shorter role that is a prefix of the wanted role')
assert.equal(hasRole({ roles: [''] }, 'admin'), false, 'hasRole: empty-string role')

assert.equal(isAdmin(reqOf(null)), false, 'isAdmin: no user')
assert.equal(isAdmin(reqOf(editor)), false, 'isAdmin: editor')
assert.equal(isAdmin(reqOf({ email: 'x@y.z' })), false, 'isAdmin: user with no roles field')
assert.equal(isAdmin(reqOf(admin)), true, 'isAdmin: admin')
assert.equal(isAdmin(reqOf(both)), true, 'isAdmin: admin among several roles')
assert.equal(isAdmin(reqOf({ roles: ['administrator', 'superadmin', 'adm'] })), false, 'isAdmin: near-miss role names')

assert.equal(isAdminOrEditor(reqOf(null)), false, 'isAdminOrEditor: no user')
assert.equal(isAdminOrEditor(reqOf({ roles: ['viewer'] })), false, 'isAdminOrEditor: other role')
assert.equal(isAdminOrEditor(reqOf(editor)), true, 'isAdminOrEditor: editor')
assert.equal(isAdminOrEditor(reqOf(admin)), true, 'isAdminOrEditor: admin')

assert.equal(isAdminFieldLevel(reqOf(null)), false, 'isAdminFieldLevel: no user')
assert.equal(isAdminFieldLevel(reqOf(editor)), false, 'isAdminFieldLevel: editor')
assert.equal(isAdminFieldLevel(reqOf(admin)), true, 'isAdminFieldLevel: admin')

assert.equal(isAdminUser(null), false, 'isAdminUser: null')
assert.equal(isAdminUser(editor), false, 'isAdminUser: editor')
assert.equal(isAdminUser(admin), true, 'isAdminUser: admin')

assert.equal(isAuthenticated(reqOf(null)), false, 'isAuthenticated: no user')
assert.equal(isAuthenticated(reqOf({})), true, 'isAuthenticated: any user object (roles not required)')
assert.equal(anyone(reqOf(null)), true, 'anyone: public')
assert.equal(anyone(reqOf(editor)), true, 'anyone: also allows a signed-in user')

// --- formatSlug ---
assert.equal(formatSlug('Hello World'), 'hello-world', 'formatSlug: spaces + case')
assert.equal(formatSlug('  Hello   World  '), 'hello-world', 'formatSlug: trims and collapses whitespace')
assert.equal(formatSlug('Hello, World!'), 'hello-world', 'formatSlug: punctuation dropped')
assert.equal(formatSlug('a/b/c'), 'abc', 'formatSlug: slashes dropped (not turned into hyphens)')
assert.equal(formatSlug('snake_case_name'), 'snake-case-name', 'formatSlug: underscores -> hyphens')
assert.equal(formatSlug('a--b---c'), 'a-b-c', 'formatSlug: repeated dashes collapsed')
assert.equal(formatSlug('a - b'), 'a-b', 'formatSlug: spaced dash collapses to one hyphen')
assert.equal(formatSlug('--leading and trailing--'), 'leading-and-trailing', 'formatSlug: edge dashes trimmed')
assert.equal(formatSlug('Version 2.0'), 'version-20', 'formatSlug: dot dropped')
assert.equal(formatSlug(''), '', 'formatSlug: empty string')
assert.equal(formatSlug('   '), '', 'formatSlug: whitespace only')
assert.equal(formatSlug('!!!'), '', 'formatSlug: punctuation only')
// CURRENT BEHAVIOR (possible bug, documented not fixed): accented and non-Latin letters are
// DROPPED, not transliterated, because the punctuation regex uses \w (ASCII-only).
assert.equal(formatSlug('Café Münster'), 'caf-mnster', 'formatSlug: accents dropped, not transliterated (current behavior)')
assert.equal(formatSlug('日本'), '', 'formatSlug: non-Latin text yields empty slug (current behavior)')

// --- deriveSlug / slugField ---
const derive = deriveSlug('title')
assert.equal(derive({ value: 'Keep/This', data: { title: 'Other' } }), 'Keep/This', 'deriveSlug: existing value untouched')
assert.equal(derive({ value: '', data: { title: 'My Title' } }), 'my-title', 'deriveSlug: derives when blank')
assert.equal(derive({ value: undefined, data: { title: 'My Title' } }), 'my-title', 'deriveSlug: derives when undefined')
assert.equal(derive({ value: undefined, data: {} }), undefined, 'deriveSlug: no source -> value passthrough')
assert.equal(derive({ value: null, data: { title: 'My Title' } }), 'my-title', 'deriveSlug: derives when null')
assert.equal(derive({ value: '   ', data: { title: 'My Title' } }), 'my-title', 'deriveSlug: whitespace-only value counts as blank')
assert.equal(derive({ value: undefined, data: undefined }), undefined, 'deriveSlug: no data object -> value passthrough')
assert.equal(derive({ value: undefined, data: { title: '   ' } }), undefined, 'deriveSlug: whitespace-only source -> value passthrough (not an empty slug)')
assert.equal(derive({ value: '', data: { title: 42 } }), '', 'deriveSlug: non-string source -> value passthrough')
assert.equal(deriveSlug('name')({ value: '', data: { title: 'Wrong', name: 'Right One' } }), 'right-one', 'deriveSlug: reads the named source field')
// CURRENT BEHAVIOR (see the formatSlug note above): a source with no ASCII letters or digits
// derives an EMPTY slug. Nothing in the hook falls back; only `required: true` rejects it later.
assert.equal(derive({ value: '', data: { title: '日本' } }), '', 'deriveSlug: non-Latin source derives an empty slug (current behavior)')
const sf = slugField()
assert.equal(sf.name, 'slug')
assert.equal(sf.required, true)
assert.equal(sf.unique, true)
assert.equal(sf.type, 'text')
assert.equal(sf.index, true)
// Run the configured hooks in order (not an exact count): the slug must still derive.
// Like Payload: hooks run in order, may be async, and `undefined` keeps the previous value.
const runHooks = async (field, args) => {
  let value = args.value
  for (const hook of field.hooks.beforeValidate) {
    const next = await hook({ ...args, value })
    if (next !== undefined) value = next
  }
  return value
}
assert.equal(await runHooks(sf, { value: '', data: { title: 'My Title' } }), 'my-title', 'slugField: configured hooks derive the slug')
assert.equal(
  await runHooks(slugField({ sourceField: 'name' }), { value: '', data: { title: 'Wrong', name: 'Right One' } }),
  'right-one',
  'slugField: sourceField option reaches the derive hook',
)
assert.equal(sf.access.create(reqOf(admin)), true, 'slugField: admin may create')
assert.equal(sf.access.update(reqOf(editor)), false, 'slugField: editor may not update')
assert.equal(sf.access.create(reqOf(editor)), false, 'slugField: editor may not create')
assert.equal(sf.access.create(reqOf(null)), false, 'slugField: anonymous may not create')
assert.equal(sf.access.update(reqOf(null)), false, 'slugField: anonymous may not update')
assert.equal(sf.access.update(reqOf(admin)), true, 'slugField: admin may update')
// Read must stay open: default is no guard; a configured guard must allow anonymous and signed-in reads.
assert.ok(
  sf.access.read === undefined ||
    ((await sf.access.read(reqOf(null))) === true && (await sf.access.read(reqOf(editor))) === true),
  'slugField: read left open',
)
assert.equal(sf.admin.condition({}, {}, { user: editor }), false, 'slugField: hidden from editors')
assert.equal(sf.admin.condition({}, {}, { user: admin }), true, 'slugField: shown to admins')
// Injected options and overrides.
const customGuard = () => true
const customCondition = () => true
const customRead = () => true
const sfCustom = slugField({
  access: customGuard,
  hideFromUser: customCondition,
  overrides: { label: 'URL slug', admin: { position: 'sidebar' }, access: { read: customRead } },
})
assert.equal(sfCustom.access.create, customGuard, 'slugField: access option guards create')
assert.equal(sfCustom.access.update, customGuard, 'slugField: access option guards update')
assert.equal(sfCustom.access.read, customRead, 'slugField: overrides.access merges in (read added)')
assert.equal(sfCustom.admin.condition, customCondition, 'slugField: hideFromUser option used as admin.condition')
assert.equal(sfCustom.admin.position, 'sidebar', 'slugField: overrides.admin merges in')
assert.equal(sfCustom.label, 'URL slug', 'slugField: other overrides applied')
const sfRead = slugField({ overrides: { access: { read: customRead } } })
const overrideUpdate = ({ req }) => req.user?.roles?.includes('editor') === true
const sfUpdate = slugField({ overrides: { access: { update: overrideUpdate } } })
assert.equal(sfUpdate.access.update, overrideUpdate, 'slugField: update override takes precedence over the default update guard')
assert.equal(sfUpdate.access.update(reqOf(editor)), true, 'slugField: overriding update lets an editor update')
assert.equal(sfUpdate.access.create(reqOf(editor)), false, 'slugField: update override leaves the create guard default')
assert.equal(sfRead.access.create(reqOf(editor)), false, 'slugField: overrides.access keeps the default create guard')
assert.equal(sfRead.access.update(reqOf(editor)), false, 'slugField: overrides.access keeps the default update guard')

console.log('✓ smoke: all assertions passed')
