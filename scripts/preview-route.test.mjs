// Runtime test for the BUILT `dist/next` preview handler (run `pnpm build` first):
//   node scripts/preview-route.test.mjs
//
// The handler imports `payload`, `next/headers` and `next/navigation`. Loading the real
// packages would need a Payload config and a Next request context, so the test copies
// the built handler into a temp dir whose node_modules holds tiny stubs of those three
// modules, then imports it from there.
import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'payload-kit-preview-'))
after(() => fs.rm(tmp, { recursive: true, force: true }))

const write = async (rel, text) => {
  const file = path.join(tmp, rel)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
}

// The fixture is outside the package. Older Node 20 versions need its module type.
await write('package.json', JSON.stringify({ type: 'module' }))

// Shared record of what the stubs saw, reset per request.
await write('state.js', 'export const state = { redirect: undefined, draft: undefined }\n')
await write('node_modules/payload/package.json', JSON.stringify({ name: 'payload', type: 'module', exports: './index.js' }))
await write(
  'node_modules/payload/index.js',
  `export const getPayload = async () => ({
  auth: async () => ({ user: { id: 1 } }),
  logger: { error() {} },
})
`,
)
await write(
  'node_modules/next/package.json',
  JSON.stringify({ name: 'next', type: 'module', exports: { './headers': './headers.js', './navigation': './navigation.js' } }),
)
await write(
  'node_modules/next/headers.js',
  `import { state } from '../../state.js'
export const draftMode = async () => ({
  enable() { state.draft = 'enabled' },
  disable() { state.draft = 'disabled' },
})
`,
)
// Next's real redirect() throws NEXT_REDIRECT; the stub records the target and throws too.
await write(
  'node_modules/next/navigation.js',
  `import { state } from '../../state.js'
export const redirect = (url) => {
  state.redirect = url
  throw Object.assign(new Error('NEXT_REDIRECT'), { digest: 'NEXT_REDIRECT' })
}
`,
)
await fs.copyFile(path.resolve('dist/next/index.js'), path.join(tmp, 'handler.js'))

const { previewRouteHandler } = await import(pathToFileURL(path.join(tmp, 'handler.js')).href)
const { state } = await import(pathToFileURL(path.join(tmp, 'state.js')).href)

const { GET } = previewRouteHandler({ config: {}, previewSecret: 's3cret' })

/** Call the handler with `path`; return the Response, or `{ redirect }` if it redirected. */
const preview = async (target) => {
  state.redirect = undefined
  state.draft = undefined
  const url = new URL('https://site.test/next/preview')
  url.searchParams.set('previewSecret', 's3cret')
  url.searchParams.set('path', target)
  try {
    return await GET({ url: url.href, headers: new Headers() })
  } catch (err) {
    if (err?.digest === 'NEXT_REDIRECT') return { redirect: state.redirect }
    throw err
  }
}

test('a relative path redirects with draft mode on', async () => {
  const res = await preview('/news/a/')
  assert.deepEqual(res, { redirect: '/news/a/' })
  assert.equal(state.draft, 'enabled')
})

test('the home page path `/` redirects', async () => {
  assert.deepEqual(await preview('/'), { redirect: '/' })
})

test('a relative path with a query string still redirects', async () => {
  assert.deepEqual(await preview('/news/a/?x=1#top'), { redirect: '/news/a/?x=1#top' })
})

for (const target of [
  '//evil.example', // protocol-relative: a browser opens https://evil.example/
  '//evil.example/news/a/',
  '/\\evil.example', // browsers read `\` as `/`
  '/news\\evil.example', // any backslash is refused, not only a leading one
  '/\t/evil.example', // browsers strip tabs and newlines from URLs
  '/\n/evil.example',
  'https://evil.example',
  'evil.example',
]) {
  test(`refuses ${JSON.stringify(target)} as the redirect target`, async () => {
    const res = await preview(target)
    assert.ok(res instanceof Response, `expected a refusal, got ${JSON.stringify(res)}`)
    assert.equal(res.status, 500)
    assert.equal(await res.text(), 'This endpoint can only be used for relative previews')
    assert.equal(state.redirect, undefined)
    assert.equal(state.draft, undefined, 'draft mode must not change for a refused path')
  })
}
