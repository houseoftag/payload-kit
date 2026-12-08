// Editor (non-admin) saves with the default slugField(), run through Payload's REAL field
// pipeline: the sanitized collection config from `buildConfig`, then Payload's own
// beforeValidate and beforeChange field traversals, in the order the create/update
// operations call them (field hooks -> field access -> fallback, then beforeChange hooks ->
// validation). No database adapter is a dev dependency, so no document is stored; the
// `unique` index is not exercised here.
//
// Note: for an editor, the field's `admin.condition` hides the slug, and Payload skips
// validation for a field whose condition fails. So without the fix the save does NOT fail
// `required`; the slug is silently missing from the data that would be written. The slug
// value is the real assertion below; the empty `errors` checks only guard against new errors.
//
// Run after a build: `pnpm build && node --test scripts/slug-editor.test.mjs`
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { beforeChangeTraverseFields, beforeValidateTraverseFields, buildConfig } from 'payload'
import { slugField } from '../dist/fields/index.js'

const admin = { id: 1, roles: ['admin'] }
const editor = { id: 2, roles: ['editor'] }

const configFor = async (slugOptions) => {
  const config = await buildConfig({
    secret: 'test-secret',
    // Stub adapter: sanitizing a config needs one, but nothing here touches the database.
    db: { defaultIDType: 'number', init: () => ({}) },
    collections: [
      {
        slug: 'posts',
        versions: { drafts: true },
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
const save = async ({ slugOptions, operation, user, data, doc = {} }) => {
  const { config, collection } = await configFor(slugOptions)
  const req = {
    user,
    locale: undefined,
    context: {},
    payload: { config },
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
