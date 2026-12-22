// resolveLinks must not overwrite a typed custom URL with a stale internal link.
// Runs against the BUILT dist, like smoke.mjs: `pnpm build && node scripts/link-resolve.test.mjs`.
import assert from 'node:assert/strict'
import { defineRoutes, resolveLinks } from '../dist/index.js'

const routes = defineRoutes({
  trailingSlash: true,
  routes: {
    pages: { prefix: '', rootSlug: 'home', rootPath: '/' },
    news: { prefix: '/news', label: 'News post' },
  },
})
const staleLinkTo = { relationTo: 'news', value: { slug: 'old-post' } }

// custom link keeps its typed href even when an old internal pick is still in the data
const custom = resolveLinks(
  { linkType: 'custom', href: 'https://example.com/x', linkTo: staleLinkTo },
  routes,
)
assert.equal(custom.href, 'https://example.com/x', 'custom link keeps its typed href')

// internal link resolves from the picked doc
const internal = resolveLinks({ linkType: 'internal', href: '', linkTo: staleLinkTo }, routes)
assert.equal(internal.href, '/news/old-post/', 'internal link resolves')

// legacy row with no linkType still resolves
const legacy = resolveLinks({ href: '', linkTo: staleLinkTo }, routes)
assert.equal(legacy.href, '/news/old-post/', 'legacy row without linkType resolves')

console.log('link-resolve: all assertions passed')
