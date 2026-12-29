// Editor (non-admin) saves with the default slugField(), run through Payload's REAL field
// pipeline: the sanitized collection config from `buildConfig`, then Payload's own
// beforeValidate and beforeChange field traversals, in the order the create/update
// operations call them (field hooks -> field access -> fallback, then beforeChange hooks ->
// validation). No database adapter is a dev dependency, so these first tests store no
// document; the `unique` index is not exercised. The `ops:` tests further down run Payload's
// real operations on a small in-memory adapter for the version restore and publish cases.
//
// Note: for an editor, the field's `admin.condition` hides the slug, and Payload skips
// validation for a field whose condition fails. So without the fix the save does NOT fail
// `required`; the slug is silently missing from the data that would be written. The slug
// value is the real assertion below; the empty `errors` checks only guard against new errors.
//
// Run after a build: `pnpm build && node --test scripts/slug-editor.test.mjs`
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BasePayload,
  beforeChangeTraverseFields,
  beforeValidateTraverseFields,
  buildConfig,
  createDatabaseAdapter,
} from 'payload'
import { slugField } from '../dist/fields/index.js'

const admin = { id: 1, roles: ['admin'] }
const editor = { id: 2, roles: ['editor'] }

const configFor = async (slugOptions, versions = { drafts: { autosave: true } }) => {
  const config = await buildConfig({
    secret: 'test-secret',
    // Stub adapter: sanitizing a config needs one, but nothing here touches the database.
    db: { defaultIDType: 'number', init: () => ({}) },
    collections: [
      {
        slug: 'posts',
        versions, // default: as the kit's plugin sets it (src/plugin/index.ts)
        fields: [{ name: 'title', type: 'text' }, { name: 'name', type: 'text' }, slugField(slugOptions)],
      },
    ],
  })
  return { config, collection: config.collections.find((c) => c.slug === 'posts') }
}

/**
 * Save `data` as `user` the way Payload's create/update operations do, minus the database:
 * beforeValidate (field hooks, then field access, then fallback to the stored value), then
 * beforeChange (field hooks, then validation). Returns the data that would be written and
 * the validation errors.
 */
const save = async ({ slugOptions, versions, operation, user, data, doc = {} }) => {
  const { config, collection } = await configFor(slugOptions, versions)
  const req = {
    user,
    locale: undefined,
    context: {},
    // No stored rows here, so there is no published document to read a slug from.
    payload: { config, db: { findOne: async () => null, countVersions: async () => ({ totalDocs: 0 }) } },
    t: (key) => key,
  }
  const id = doc.id
  const validated = structuredClone(data)
  await beforeValidateTraverseFields({
    id,
    collection,
    context: req.context,
    data: validated,
    doc,
    fields: collection.fields,
    global: null,
    operation,
    overrideAccess: false,
    parentIndexPath: '',
    parentIsLocalized: false,
    parentPath: '',
    parentSchemaPath: '',
    req,
    siblingData: validated,
    siblingDoc: doc,
  })
  const changed = structuredClone(validated)
  const errors = []
  await beforeChangeTraverseFields({
    id,
    collection,
    context: req.context,
    data: changed,
    doc,
    docWithLocales: doc,
    errors,
    fieldLabelPath: '',
    fields: collection.fields,
    global: null,
    mergeLocaleActions: [],
    operation,
    overrideAccess: false,
    parentIndexPath: '',
    parentIsLocalized: false,
    parentPath: '',
    parentSchemaPath: '',
    req,
    siblingData: changed,
    siblingDoc: doc,
    siblingDocWithLocales: doc,
    skipValidation: false,
  })
  return { data: changed, errors: errors.map((e) => `${e.path}: ${e.message}`) }
}

test('control: admin create derives the slug from the title', async () => {
  const { data, errors } = await save({ operation: 'create', user: admin, data: { title: 'Hello World' } })
  assert.deepEqual(errors, [])
  assert.equal(data.slug, 'hello-world')
})

test('editor create derives the slug from the title', async () => {
  const { data, errors } = await save({ operation: 'create', user: editor, data: { title: 'Hello World' } })
  assert.deepEqual(errors, [], 'editor create must pass the required check')
  assert.equal(data.slug, 'hello-world')
})

test('editor update of a slugless draft (publish) derives the slug', async () => {
  const doc = { id: 7, title: 'Draft Post', _status: 'draft' }
  const { data, errors } = await save({
    operation: 'update',
    user: editor,
    data: { title: 'Draft Post', _status: 'published' },
    doc,
  })
  assert.deepEqual(errors, [], 'editor publish of a slugless draft must pass the required check')
  assert.equal(data.slug, 'draft-post')
})

test('editor update that does not send the title still derives from the stored title', async () => {
  const doc = { id: 8, title: 'Stored Title', _status: 'draft' }
  const { data, errors } = await save({ operation: 'update', user: editor, data: { _status: 'published' }, doc })
  assert.deepEqual(errors, [])
  assert.equal(data.slug, 'stored-title')
})

test('editor cannot set a custom slug on create (it is replaced by the derived one)', async () => {
  const { data, errors } = await save({
    operation: 'create',
    user: editor,
    data: { title: 'Hello World', slug: 'my-custom-slug' },
  })
  assert.deepEqual(errors, [])
  assert.notEqual(data.slug, 'my-custom-slug')
  assert.equal(data.slug, 'hello-world')
})

test('editor cannot change an existing slug on update (the stored slug is kept)', async () => {
  const doc = { id: 9, title: 'Hello World', slug: 'original-slug', _status: 'published' }
  const { data, errors } = await save({
    operation: 'update',
    user: editor,
    data: { title: 'A New Title', slug: 'hijacked' },
    doc,
  })
  assert.deepEqual(errors, [])
  assert.equal(data.slug, 'original-slug')
})

test('admin custom slug on create is kept as entered (not reformatted)', async () => {
  const { data, errors } = await save({
    operation: 'create',
    user: admin,
    data: { title: 'History', slug: 'about/history' },
  })
  assert.deepEqual(errors, [])
  assert.equal(data.slug, 'about/history')
})

test('admin may change the slug on update', async () => {
  const doc = { id: 10, title: 'Hello World', slug: 'hello-world', _status: 'published' }
  const { data, errors } = await save({ operation: 'update', user: admin, data: { slug: 'new-slug' }, doc })
  assert.deepEqual(errors, [])
  assert.equal(data.slug, 'new-slug')
})

test('admin who clears the slug with a title that gives no slug fails validation (old slug not kept)', async () => {
  const doc = { id: 11, title: 'Hello World', slug: 'hello-world', _status: 'published' }
  const { data, errors } = await save({ operation: 'update', user: admin, data: { title: '!!!', slug: '' }, doc })
  assert.equal(data.slug, '')
  assert.equal(errors.length, 1)
  assert.match(errors[0], /^slug: /)
})

test('sourceField option: editor create derives from the named field', async () => {
  const { data, errors } = await save({
    slugOptions: { sourceField: 'name' },
    operation: 'create',
    user: editor,
    data: { title: 'Wrong', name: 'Right One' },
  })
  assert.deepEqual(errors, [])
  assert.equal(data.slug, 'right-one')
})

// ---------------------------------------------------------------------------------------
// Version restore and publish, through Payload's REAL operations (create, update,
// restoreVersion, duplicate) on a small in-memory database adapter. The field traversals
// above use one stored doc, so they cannot show the version cases: a restore skips
// Payload's stored-value fallback, and an update of a drafts collection reads the LATEST
// version (which can be a draft) as the stored doc, not the published row.
// ---------------------------------------------------------------------------------------

const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj)
const match = (doc, where) => {
  if (!where || Object.keys(where).length === 0) return true
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'and') return cond.every((w) => match(doc, w))
    if (key === 'or') return cond.some((w) => match(doc, w))
    const v = get(doc, key)
    return Object.entries(cond).every(([op, x]) => {
      switch (op) {
        case 'equals': return v == x
        case 'not_equals': return v != x
        case 'in': return (Array.isArray(x) ? x : String(x).split(',')).some((y) => y == v)
        case 'not_in': return !(Array.isArray(x) ? x : String(x).split(',')).some((y) => y == v)
        case 'exists': return x === true || x === 'true' ? v !== undefined && v !== null : v === undefined || v === null
        case 'less_than_equal': return v <= x
        case 'less_than': return v < x
        case 'greater_than_equal': return v >= x
        case 'greater_than': return v > x
        default: throw new Error(`memdb: unsupported operator ${op} on ${key}`)
      }
    })
  })
}
const page = (docs, { limit, page: n = 1, skip, pagination } = {}) => {
  const start = skip ?? (limit ? (n - 1) * limit : 0)
  const out = limit > 0 ? docs.slice(start, start + limit) : docs.slice(start)
  return { docs: out.map((d) => structuredClone(d)), totalDocs: docs.length, limit: limit ?? docs.length, page: n, totalPages: limit ? Math.ceil(docs.length / limit) : 1, hasNextPage: false, hasPrevPage: false, pagingCounter: 1, nextPage: null, prevPage: null }
}
const sortDocs = (docs, sort) => {
  const key = Array.isArray(sort) ? sort[0] : sort
  if (!key) return docs
  const desc = key.startsWith('-')
  const k = desc ? key.slice(1) : key
  const cmp = (x, y) => (x > y ? 1 : x < y ? -1 : 0)
  // Two writes in the same millisecond tie on a date key. Row ids only grow, so the id
  // breaks the tie and the later row still counts as the later one.
  return [...docs].sort((a, b) => (cmp(get(a, k), get(b, k)) || cmp(a.id, b.id)) * (desc ? -1 : 1))
}

const memdb = () => {
  const tables = {}
  const versions = {}
  let seq = 0
  let clock = Date.parse('2026-01-01T00:00:00Z')
  const now = () => new Date((clock += 1000)).toISOString()
  const t = (slug) => (tables[slug] ??= [])
  const v = (slug) => (versions[slug] ??= [])
  return {
    tables,
    versions,
    defaultIDType: 'number',
    init: ({ payload }) =>
      createDatabaseAdapter({
        name: 'memdb',
        payload,
        defaultIDType: 'number',
        packageName: 'memdb',
        init: async () => {},
        connect: async () => {},
        destroy: async () => {},
        create: async ({ collection, data }) => {
          const doc = { ...structuredClone(data), id: data.id ?? ++seq, createdAt: data.createdAt ?? now(), updatedAt: data.updatedAt ?? now() }
          t(collection).push(doc)
          return structuredClone(doc)
        },
        find: async ({ collection, where, limit, page: n, skip, pagination, sort }) => page(sortDocs(t(collection).filter((d) => match(d, where)), sort), { limit, page: n, skip, pagination }),
        findOne: async ({ collection, where }) => structuredClone(t(collection).find((d) => match(d, where)) ?? null),
        count: async ({ collection, where }) => ({ totalDocs: t(collection).filter((d) => match(d, where)).length }),
        updateOne: async ({ collection, id, where, data }) => {
          const doc = t(collection).find((d) => (id != null ? d.id == id : match(d, where)))
          if (!doc) return null
          Object.assign(doc, structuredClone(data), { id: doc.id, updatedAt: now() })
          return structuredClone(doc)
        },
        deleteOne: async ({ collection, where }) => {
          const i = t(collection).findIndex((d) => match(d, where))
          return i < 0 ? null : t(collection).splice(i, 1)[0]
        },
        deleteMany: async ({ collection, where }) => {
          tables[collection] = t(collection).filter((d) => !match(d, where))
        },
        findVersions: async ({ collection, where, limit, page: n, skip, pagination, sort }) => page(sortDocs(v(collection).filter((d) => match(d, where)), sort), { limit, page: n, skip, pagination }),
        countVersions: async ({ collection, where }) => ({ totalDocs: v(collection).filter((d) => match(d, where)).length }),
        createVersion: async ({ collectionSlug, parent, versionData, autosave, createdAt, updatedAt }) => {
          for (const row of v(collectionSlug)) if (row.parent == parent) row.latest = false
          const row = { id: ++seq, parent, version: structuredClone(versionData), latest: true, createdAt: createdAt ?? now(), updatedAt: updatedAt ?? now() }
          // Payload adds the `autosave` column only when the collection turns autosave on
          // (`versions/buildCollectionFields.js`). With `drafts: true` the real table has no such
          // column, and an autosave then never updates a version in place. Store it the same way.
          if (typeof payload.collections[collectionSlug].config.versions?.drafts?.autosave === 'object') row.autosave = Boolean(autosave)
          v(collectionSlug).push(row)
          return structuredClone(row)
        },
        updateVersion: async ({ collection, id, where, versionData }) => {
          const row = v(collection).find((d) => (id != null ? d.id == id : match(d, where)))
          if (!row) return null
          // Payload passes the whole version row here ({ createdAt, latest, parent, updatedAt,
          // version }), not only the inner `version` data (`versions/updateLatestVersion.js`).
          Object.assign(row, structuredClone(versionData), { id: row.id })
          return structuredClone(row)
        },
        deleteVersions: async ({ collection, where }) => {
          versions[collection] = v(collection).filter((d) => !match(d, where))
        },
        queryDrafts: async ({ collection, where, limit, pagination, sort }) => {
          const latest = v(collection).filter((r) => r.latest).map((r) => ({ ...r.version, id: r.parent }))
          return page(sortDocs(latest.filter((d) => match(d, where)), sort), { limit, pagination })
        },
      }),
  }
}

const opsPayload = async ({ postsHooks } = {}) => {
  const db = memdb()
  const config = await buildConfig({
    secret: 'test-secret',
    db,
    telemetry: false,
    collections: [
      {
        slug: 'users',
        auth: true,
        fields: [{ name: 'roles', type: 'select', hasMany: true, options: ['admin', 'editor'] }],
      },
      {
        slug: 'posts',
        access: { read: () => true, create: () => true, update: () => true, readVersions: () => true },
        versions: { drafts: { autosave: true } }, // as the kit's plugin sets it (src/plugin/index.ts)
        hooks: postsHooks,
        fields: [{ name: 'title', type: 'text' }, slugField()],
      },
    ],
  })
  const payload = await new BasePayload().init({ config, disableOnInit: true })
  payload.logger.level = 'error'
  const as = (user) => ({ collection: 'posts', user: { ...user, collection: 'users' }, overrideAccess: false })
  const published = (id) => db.tables.posts.find((d) => d.id == id)
  const latestVersion = (id) => db.versions.posts.find((r) => r.parent == id && r.latest).version
  return { payload, db, as, published, latestVersion }
}

/** A published post whose title and slug changed once: version 1 is the older one. */
const postWithHistory = async (ops) => {
  const { payload, as } = ops
  const doc = await payload.create({ ...as(admin), data: { title: 'Prior Title', _status: 'published' } })
  await payload.update({
    ...as(admin),
    id: doc.id,
    data: { title: 'Current Title', slug: 'current-url', _status: 'published' },
  })
  const { docs } = await payload.findVersions({ collection: 'posts', where: { parent: { equals: doc.id } }, sort: 'createdAt' })
  assert.equal(docs[0].version.slug, 'prior-title', 'setup: version 1 is the older slug')
  return { id: doc.id, olderVersionID: docs[0].id }
}

test('ops: editor restore of an older version keeps the current slug (publish restore)', async () => {
  const ops = await opsPayload()
  const { id, olderVersionID } = await postWithHistory(ops)
  const restored = await ops.payload.restoreVersion({ ...ops.as(editor), id: olderVersionID })
  assert.equal(restored.title, 'Prior Title', 'the restore itself happened')
  assert.equal(restored.slug, 'current-url')
  assert.equal(ops.published(id).slug, 'current-url')
})

test('ops: editor restore of an older version as a draft keeps the current slug', async () => {
  const ops = await opsPayload()
  const { id, olderVersionID } = await postWithHistory(ops)
  await ops.payload.restoreVersion({ ...ops.as(editor), id: olderVersionID, draft: true })
  assert.equal(ops.latestVersion(id).title, 'Prior Title', 'the restore itself happened')
  assert.equal(ops.latestVersion(id).slug, 'current-url')
  assert.equal(ops.published(id).slug, 'current-url')
})

test('ops: admin restore keeps the restored version\'s slug', async () => {
  const ops = await opsPayload()
  const { id, olderVersionID } = await postWithHistory(ops)
  const restored = await ops.payload.restoreVersion({ ...ops.as(admin), id: olderVersionID })
  assert.equal(restored.slug, 'prior-title')
  assert.equal(ops.published(id).slug, 'prior-title')
})

/** A published post (slug `current-url`) whose latest version is a slugless draft. */
const legacySluglessDraft = async (ops) => {
  const { payload, as, published } = ops
  const doc = await payload.create({ ...as(admin), data: { title: 'Current Title', slug: 'current-url', _status: 'published' } })
  // A draft saved before this fix: the editor's save dropped the slug. Written straight to
  // the versions table, so the latest version differs from the published row.
  const { slug: _dropped, ...rest } = published(doc.id)
  await payload.db.createVersion({
    collectionSlug: 'posts',
    parent: doc.id,
    versionData: { ...rest, title: 'Prior Title', _status: 'draft' },
    updatedAt: new Date(Date.now() + 1000).toISOString(),
  })
  assert.equal(ops.latestVersion(doc.id).slug, undefined, 'setup: the latest draft has no slug')
  assert.equal(published(doc.id).slug, 'current-url', 'setup: the published row has the slug')
  return doc
}

test('ops: editor publish of a legacy slugless draft keeps the published slug', async () => {
  const ops = await opsPayload()
  const { payload, as, published } = ops
  const doc = await legacySluglessDraft(ops)
  const result = await payload.update({ ...as(editor), id: doc.id, data: { _status: 'published' } })
  assert.equal(result.title, 'Prior Title', 'the draft was published')
  assert.equal(result.slug, 'current-url')
  assert.equal(published(doc.id).slug, 'current-url')
})

test('ops: a read hook that rewrites the slug does not change the kept published slug', async () => {
  const ops = await opsPayload({ postsHooks: { afterRead: [({ doc }) => ({ ...doc, slug: 'read-only-alias' })] } })
  const doc = await legacySluglessDraft(ops)
  await ops.payload.update({ ...ops.as(editor), id: doc.id, data: { _status: 'published' } })
  assert.equal(ops.published(doc.id).slug, 'current-url')
})

test('ops: a throwing read hook does not stop an editor publish', async () => {
  const ops = await opsPayload({
    postsHooks: {
      beforeOperation: [({ args, operation }) => {
        if (operation === 'read') throw new Error('reads blocked')
        return args
      }],
    },
  })
  const doc = await legacySluglessDraft(ops)
  const result = await ops.payload.update({ ...ops.as(editor), id: doc.id, data: { _status: 'published' } })
  assert.equal(result.slug, 'current-url')
  assert.equal(ops.published(doc.id).slug, 'current-url')
})

test('ops: the published-slug lookup leaves req.query.depth unchanged', async () => {
  const seen = []
  const ops = await opsPayload({ postsHooks: { afterChange: [({ req }) => { seen.push(req.query?.depth) }] } })
  const doc = await legacySluglessDraft(ops)
  seen.length = 0
  await ops.payload.update({ ...ops.as(editor), id: doc.id, data: { _status: 'published' }, depth: 2 })
  assert.deepEqual(seen, [2])
})

test('ops: editor publish of a document that never had a slug derives one', async () => {
  const ops = await opsPayload()
  const { payload, db, as, published } = ops
  const doc = await payload.create({ ...as(editor), data: { title: 'Fresh Post' }, draft: true })
  delete published(doc.id).slug
  for (const row of db.versions.posts) delete row.version.slug
  const result = await payload.update({ ...as(editor), id: doc.id, data: { _status: 'published' } })
  assert.equal(result.slug, 'fresh-post')
})

test('ops: editor create derives, and a submitted slug is discarded', async () => {
  const { payload, as } = await opsPayload()
  const doc = await payload.create({ ...as(editor), data: { title: 'Hello World', slug: 'mine' } })
  assert.equal(doc.slug, 'hello-world')
})

test('ops: editor update and autosave cannot change an existing slug', async () => {
  const { payload, as, published, latestVersion } = await opsPayload()
  const doc = await payload.create({ ...as(admin), data: { title: 'Hello', slug: 'kept', _status: 'published' } })
  await payload.update({ ...as(editor), id: doc.id, data: { title: 'New', slug: 'hijacked', _status: 'published' } })
  assert.equal(published(doc.id).slug, 'kept')
  await payload.update({ ...as(editor), id: doc.id, data: { title: 'Newer', slug: 'hijacked' }, draft: true, autosave: true })
  assert.equal(latestVersion(doc.id).slug, 'kept')
})

test('harness: the test collection matches the kit config and the real autosave schema', async () => {
  // Payload 3.85.1 turns autosave off for `drafts: true`; the plugin sets `drafts.autosave`
  // (src/plugin/index.ts). Without the object, no `autosave` column exists, an autosave never
  // updates a version in place, and the in-place tests would not cover the real path.
  const { payload, db, as } = await opsPayload()
  const drafts = payload.collections.posts.config.versions.drafts
  assert.equal(typeof drafts.autosave, 'object', 'the posts collection has autosave on')
  const doc = await payload.create({ ...as(editor), data: { title: 'Hello' } })
  await payload.update({ ...as(editor), id: doc.id, data: { title: 'Hello 2' }, draft: true, autosave: true })
  const rows = db.versions.posts.filter((r) => r.parent == doc.id)
  assert.ok(rows.every((r) => 'autosave' in r), 'every stored version row has the autosave column')
  assert.ok(rows.some((r) => r.autosave === true), 'the autosave was stored as an autosave version')
})

test('ops: consecutive editor autosaves update one version in place and keep the slug', async () => {
  const { payload, db, as, published, latestVersion } = await opsPayload()
  const doc = await payload.create({ ...as(admin), data: { title: 'Hello', slug: 'kept', _status: 'published' } })
  const autosave = (title) =>
    payload.update({ ...as(editor), id: doc.id, data: { title, slug: 'hijacked' }, draft: true, autosave: true })
  await autosave('Newer')
  const rows = db.versions.posts.length
  // The second autosave takes Payload's in-place path (`db.updateVersion`), not `createVersion`.
  await autosave('Newest')
  assert.equal(db.versions.posts.length, rows, 'the second autosave updated the autosave version in place')
  assert.equal(latestVersion(doc.id).title, 'Newest', 'the second autosave was stored')
  assert.equal(latestVersion(doc.id).slug, 'kept')
  // The third autosave reads back the row that the in-place update wrote.
  await autosave('Newest again')
  assert.equal(db.versions.posts.length, rows)
  assert.equal(latestVersion(doc.id).title, 'Newest again')
  assert.equal(latestVersion(doc.id).slug, 'kept')
  assert.equal(published(doc.id).slug, 'kept')
})

test('ops: duplicate still gets a new slug', async () => {
  const { payload, as } = await opsPayload()
  const doc = await payload.create({ ...as(admin), data: { title: 'Hello', slug: 'hello', _status: 'published' } })
  const copy = await payload.duplicate({ ...as(editor), id: doc.id })
  assert.notEqual(copy.slug, 'hello')
})

// ---------------------------------------------------------------------------------------
// An auto-generated slug follows the title until the first publication, then stays stable.
// ---------------------------------------------------------------------------------------

/** An empty draft, then one autosave per title, as the admin screen does while someone types. */
const typeTitles = async (ops, user, titles) => {
  const doc = await ops.payload.create({ ...ops.as(user), data: {}, draft: true })
  const slugs = []
  for (const title of titles) {
    // The admin screen sends the whole form, so an admin sends the stored slug back.
    const slug = ops.latestVersion(doc.id).slug
    const saved = await ops.payload.update({
      ...ops.as(user), id: doc.id, data: { title, slug }, draft: true, autosave: true,
    })
    slugs.push(saved.slug)
  }
  return { id: doc.id, slugs }
}

for (const [role, user] of [['editor', editor], ['admin', admin]]) {
  test(`ops: ${role} autosaves follow the title, and publish then freezes the slug`, async () => {
    const ops = await opsPayload()
    const { payload, as, published, latestVersion } = ops
    const { id, slugs } = await typeTitles(ops, user, ['H', 'Hel', 'Hello World'])
    assert.deepEqual(slugs, ['h', 'hel', 'hello-world'])
    await payload.update({ ...as(user), id, data: { _status: 'published' } })
    assert.equal(published(id).slug, 'hello-world')
    // A later draft, its publish, and a direct publish all keep the public URL.
    await payload.update({ ...as(user), id, data: { title: 'Renamed' }, draft: true, autosave: true })
    assert.equal(latestVersion(id).slug, 'hello-world')
    await payload.update({ ...as(user), id, data: { title: 'Renamed again' }, draft: true, autosave: true })
    assert.equal(latestVersion(id).slug, 'hello-world')
    await payload.update({ ...as(user), id, data: { _status: 'published' } })
    assert.equal(published(id).title, 'Renamed again')
    assert.equal(published(id).slug, 'hello-world')
    await payload.update({ ...as(user), id, data: { title: 'Third', _status: 'published' } })
    assert.equal(published(id).slug, 'hello-world')
  })

  test(`ops: ${role} title change in the first publish is still followed`, async () => {
    const ops = await opsPayload()
    const { id } = await typeTitles(ops, user, ['Working Title'])
    await ops.payload.update({ ...ops.as(user), id, data: { title: 'Final Title', _status: 'published' } })
    assert.equal(ops.published(id).slug, 'final-title')
  })

  test(`ops: ${role} edits after an unpublish keep the published slug`, async () => {
    const ops = await opsPayload()
    const { id } = await typeTitles(ops, user, ['Hello'])
    await ops.payload.update({ ...ops.as(user), id, data: { _status: 'published' } })
    await ops.payload.update({ ...ops.as(user), id, data: { _status: 'draft' } })
    assert.equal(ops.published(id)._status, 'draft', 'setup: the document is unpublished')
    await ops.payload.update({ ...ops.as(user), id, data: { title: 'Other' }, draft: true, autosave: true })
    assert.equal(ops.latestVersion(id).slug, 'hello')
  })

  test(`ops: ${role} can empty and retype a draft title`, async () => {
    const ops = await opsPayload()
    // Created with a title, so the main row holds a slug although nothing was published.
    const { id } = await ops.payload.create({ ...ops.as(user), data: { title: 'Hello' }, draft: true })
    const slugs = []
    for (const title of ['', 'W', 'World']) {
      const slug = ops.latestVersion(id).slug
      await ops.payload.update({ ...ops.as(user), id, data: { title, slug }, draft: true, autosave: true })
      slugs.push(ops.latestVersion(id).slug)
    }
    assert.deepEqual(slugs, [null, 'w', 'world'])
  })
}

test('ops: a slug set by an admin on a draft is kept through autosaves by both roles and publish', async () => {
  const ops = await opsPayload()
  const { payload, as, published, latestVersion } = ops
  const { id } = await typeTitles(ops, admin, ['Hello'])
  await payload.update({ ...as(admin), id, data: { title: 'Hello', slug: 'about/us' }, draft: true, autosave: true })
  for (const user of [admin, editor]) {
    for (const title of ['Hello Wor', 'Hello World']) {
      await payload.update({ ...as(user), id, data: { title }, draft: true, autosave: true })
      assert.equal(latestVersion(id).slug, 'about/us')
    }
  }
  await payload.update({ ...as(editor), id, data: { title: 'Done', _status: 'published' } })
  assert.equal(published(id).slug, 'about/us')
})

test('ops: an admin who clears a manual slug on a draft gets a slug that follows again', async () => {
  const ops = await opsPayload()
  const { payload, as, latestVersion } = ops
  const doc = await payload.create({ ...as(admin), data: { title: 'Hello', slug: 'manual' }, draft: true })
  await payload.update({ ...as(admin), id: doc.id, data: { title: 'Hello', slug: '' }, draft: true })
  assert.equal(latestVersion(doc.id).slug, 'hello')
  await payload.update({ ...as(editor), id: doc.id, data: { title: 'Hello World' }, draft: true })
  assert.equal(latestVersion(doc.id).slug, 'hello-world')
})

test('ops: admin publish of a legacy slugless draft keeps the published slug', async () => {
  const ops = await opsPayload()
  const doc = await legacySluglessDraft(ops)
  await ops.payload.update({ ...ops.as(admin), id: doc.id, data: { _status: 'published' } })
  assert.equal(ops.published(doc.id).slug, 'current-url')
})

test('ops: publishing a title that gives no slug keeps the draft slug', async () => {
  const ops = await opsPayload()
  const { id } = await typeTitles(ops, editor, ['Hello'])
  await ops.payload.update({ ...ops.as(editor), id, data: { title: '!!!', _status: 'published' } })
  assert.equal(ops.published(id).slug, 'hello')
})

test('a collection without drafts is public from the first save, so its slug is stable', async () => {
  const doc = { id: 12, title: 'Hello', slug: 'hello' }
  const { data } = await save({ versions: false, operation: 'update', user: editor, data: { title: 'New' }, doc })
  assert.equal(data.slug, 'hello')
})

test('a site beforeChange hook runs after the slug hook and does not replace it', async () => {
  const seen = []
  const { data } = await save({
    slugOptions: { overrides: { hooks: { beforeChange: [({ value }) => { seen.push(value); return value }] } } },
    operation: 'create',
    user: editor,
    data: { title: 'Hello World' },
  })
  assert.equal(data.slug, 'hello-world')
  assert.deepEqual(seen, ['hello-world'])
})

test('ops: an admin form that sends the previous generated slug late does not freeze it', async () => {
  // Seen in the real admin screen: the next autosave starts before the form shows the slug that
  // the last one returned, so a newer title arrives with an older slug.
  const ops = await opsPayload()
  const { payload, as, published, latestVersion } = ops
  const { id } = await payload.create({ ...as(admin), data: {}, draft: true })
  const send = async (title, slug) => {
    await payload.update({ ...as(admin), id, data: { title, slug }, draft: true, autosave: true })
    return latestVersion(id).slug
  }
  assert.equal(await send('He', null), 'he')
  assert.equal(await send('Hello', 'he'), 'hello')
  assert.equal(await send('Hello W', 'he'), 'hello-w') // late: `he` was already replaced
  assert.equal(await send('', 'hello'), null)
  assert.equal(await send('New', 'hello-w'), 'new') // late after the title was emptied
  // The same old slug with an unchanged title is a choice that the admin made.
  assert.equal(await send('New', 'hello'), 'hello')
  assert.equal(await send('New Title', 'hello'), 'hello')
  await payload.update({ ...as(admin), id, data: { _status: 'published' } })
  assert.equal(published(id).slug, 'hello')
})
