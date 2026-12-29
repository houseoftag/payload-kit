import type { Condition, FieldAccess, FieldHook, TextField } from 'payload'
import { isAdminFieldLevel, isAdminUser } from '../access'

/** Lowercase, hyphenated, URL-safe slug from arbitrary text. Drops slashes. */
export const formatSlug = (val: string): string =>
  val
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '') // drop punctuation (incl. slashes)
    .replace(/[\s_]+/g, '-') // spaces / underscores -> hyphen
    .replace(/-+/g, '-') // collapse repeats
    .replace(/^-+|-+$/g, '') // trim leading/trailing hyphens

/**
 * Derives the slug from `sourceField` ONLY when no slug is set. An already-set value
 * passes through untouched, so admin-entered values — including multi-segment Page
 * paths that contain "/" — are never reformatted.
 */
export const deriveSlug =
  (sourceField: string): FieldHook =>
  ({ value, data }) => {
    if (typeof value === 'string' && value.trim() !== '') return value
    const source = data?.[sourceField]
    return typeof source === 'string' && source.trim() !== '' ? formatSlug(source) : value
  }

const isNonBlank = (val: unknown): val is string => typeof val === 'string' && val.trim() !== ''

/**
 * The `beforeValidate` pass. Derives a blank slug on create, and on an update that clears a
 * stored slug on purpose. A slug that is blank in both places is left to `keepOrDeriveSlug`,
 * which first looks for a published slug to keep.
 */
const deriveBlankSlug =
  (sourceField: string): FieldHook =>
  (args) => {
    const { value, previousValue, operation } = args
    if (operation === 'update' && (value === undefined || !isNonBlank(previousValue))) return value
    return deriveSlug(sourceField)(args)
  }

/**
 * The row of a document that is published now, or was at any time: a URL that may be in use.
 * `null` when it was never published. Read through the database adapter, so no collection read
 * hooks run and `req` is not changed.
 */
const findPublishedRow = async ({
  collection,
  originalDoc,
  data,
  req,
}: Parameters<FieldHook>[0]): Promise<Record<string, unknown> | null> => {
  const id = originalDoc?.id ?? data?.id
  if (!collection?.versions?.drafts || id == null) return null
  const locale = req.locale ?? undefined
  const row = (await req.payload.db.findOne({
    collection: collection.slug,
    where: { id: { equals: id } },
    locale,
    req,
  })) as Record<string, unknown> | null
  if (!row || row._status === 'published') return row
  // Unpublished again: the history still shows the earlier publication.
  const { totalDocs } = await req.payload.db.countVersions({
    collection: collection.slug,
    where: { and: [{ parent: { equals: id } }, { 'version._status': { equals: 'published' } }] },
    locale,
    req,
  })
  return totalDocs > 0 ? row : null
}

/**
 * Slugs that the title replaced a moment ago, per document. The admin screen can start the next
 * autosave before it shows the slug from the last one, and then sends the older slug back with
 * a newer title. Without this memory that old slug looks hand-made and freezes half-typed.
 * Held in this process only: a miss just means that the submitted slug is kept.
 */
const replacedSlugs = new WeakMap<object, Map<string, { at: number; slug: string }[]>>()
const STALE_FORM_MS = 30_000
const MAX_TRACKED_DOCS = 200

const recentlyReplaced = ({ req, collection, originalDoc }: Parameters<FieldHook>[0]) => {
  let docs = replacedSlugs.get(req.payload)
  if (!docs) replacedSlugs.set(req.payload, (docs = new Map()))
  const key = `${collection?.slug}:${originalDoc?.id}`
  const recent = (docs.get(key) ?? []).filter(({ at }) => Date.now() - at < STALE_FORM_MS)
  return {
    has: (slug: string) => recent.some((entry) => entry.slug === slug),
    add: (slug: string) => {
      docs.delete(key) // re-insert, so the first key is always the least recently used
      docs.set(key, [...recent, { at: Date.now(), slug }].slice(-10))
      if (docs.size > MAX_TRACKED_DOCS) docs.delete(docs.keys().next().value as string)
    },
  }
}

/**
 * The `beforeChange` pass. It runs after field access, so for a non-admin the submitted
 * slug is already gone.
 * 1. A slug that this save changes (admin input, or the `beforeValidate` result) is kept. A
 *    blank that an authorized write sent itself goes on to validation, so `required` rejects it.
 *    The exception is a generated slug that the admin screen sends back late, with a newer title.
 * 2. An unchanged slug that still matches the stored `sourceField` is an auto-generated one.
 *    It follows `sourceField` until the document is first published, so autosave cannot freeze
 *    a half-typed title. Any other slug was entered by hand and is kept.
 * 3. Once a document has been published its slug never changes here, also after an unpublish,
 *    on a version restore, or on the publish of a legacy draft that lacks a slug.
 * 4. A document that never had a slug derives one from `sourceField`.
 */
export const keepOrDeriveSlug =
  (sourceField: string): FieldHook =>
  async (args) => {
    const { value, previousValue, operation, collection, originalDoc, data, field } = args
    const late =
      operation === 'update' &&
      isNonBlank(value) &&
      data?.[sourceField] !== originalDoc?.[sourceField] &&
      recentlyReplaced(args).has(value)
    if (value !== undefined && value !== previousValue && !late)
      return deriveSlug(sourceField)(args)

    if (isNonBlank(previousValue)) {
      if (operation !== 'update' || !collection?.versions?.drafts) return previousValue
      const slugOf = (source: unknown) => (typeof source === 'string' ? formatSlug(source) : '')
      const next = slugOf(data?.[sourceField])
      if (next === previousValue || slugOf(originalDoc?.[sourceField]) !== previousValue)
        return previousValue
      if (originalDoc?._status === 'published' || (await findPublishedRow(args)))
        return previousValue
      recentlyReplaced(args).add(previousValue)
      // An emptied title empties a draft's slug too, or the old one would look hand-made later.
      return next || (data?._status === 'published' ? previousValue : null)
    }

    if (operation === 'update') {
      const name = 'name' in field && field.name ? field.name : 'slug'
      const publishedSlug = (await findPublishedRow(args))?.[name]
      if (isNonBlank(publishedSlug)) return publishedSlug
    }
    return deriveSlug(sourceField)(late ? { ...args, value: null } : args)
  }

export interface SlugFieldOptions {
  /** Sibling field the slug derives from when left blank (default `title`). */
  sourceField?: string
  /**
   * Field-level write guard (default: admins only, from the package access kit).
   * Read is intentionally left OPEN — the public frontend reads with no user, so
   * locking read would strip the slug from the live site and break routing.
   */
  access?: FieldAccess
  /** Admin-UI condition for who SEES the field (default: hidden from non-admins). */
  hideFromUser?: Condition
  /** Extra field config merged on top (e.g. a custom `validate` or `admin`). */
  overrides?: Partial<TextField>
}

/**
 * Shared slug field: required + unique, AUTO-DERIVED from `sourceField` when blank,
 * generated server-side so the required field validates even though editors never
 * supply it. Editors are kept out via `admin.condition` (UI-only) plus an admin-only
 * write guard (the actual enforcement).
 *
 * An auto-generated slug follows `sourceField` until the document is first published, then it
 * stays as it is. A slug entered by hand is never replaced. "Auto-generated" means that it
 * equals the slug of the stored `sourceField`; no extra field is stored, so a hand-entered slug
 * that is identical to the generated one also follows.
 *
 * There are two hooks because Payload runs `beforeValidate` hooks BEFORE the field's
 * create/update access: for a non-admin the access guard deletes the value derived there. The
 * `beforeChange` pass (`keepOrDeriveSlug`) runs after access, so it also covers editors, who
 * still cannot choose a slug. Hooks in `overrides.hooks.beforeChange` run after it.
 */
export const slugField = ({
  sourceField = 'title',
  access: writeAccess = isAdminFieldLevel,
  hideFromUser = (_data, _siblingData, { user }) => isAdminUser(user),
  overrides = {},
}: SlugFieldOptions = {}): TextField => {
  const { access, hooks, admin, ...rest } = overrides
  // `as TextField`: TextField is a discriminated union (hasMany true/false), and
  // spreading a Partial of it defeats TS's narrowing — so we assert the merged shape.
  return {
    name: 'slug',
    type: 'text',
    required: true,
    unique: true,
    index: true,
    ...rest,
    admin: {
      condition: hideFromUser,
      ...admin,
    },
    access: {
      create: writeAccess,
      update: writeAccess,
      ...access,
    },
    hooks: {
      beforeValidate: [deriveBlankSlug(sourceField)],
      ...hooks,
      beforeChange: [keepOrDeriveSlug(sourceField), ...(hooks?.beforeChange ?? [])],
    },
  } as TextField
}
