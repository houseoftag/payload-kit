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
 * The `beforeChange` pass. It runs after field access, so for a non-admin the submitted
 * slug is already gone. It never replaces a slug the document already has:
 * 1. a nonblank value (admin input, the stored slug, or the `beforeValidate` result) is kept;
 *    a blank that an authorized write sent itself (it differs from the stored value) is not
 *    replaced either: it goes on to validation, so `required` rejects it;
 * 2. else the current stored slug (`previousValue`) is kept. A version restore skips
 *    Payload's stored-value fallback, so this keeps an editor's restore from re-deriving
 *    the slug from the restored (older) title;
 * 3. else, on an update of a drafts-enabled collection, the published document's slug is
 *    kept. The stored doc here is the latest draft, which can lack a slug (legacy drafts)
 *    while the published row has one. It is read through the database adapter, so no
 *    collection read hooks run and `req` is not changed;
 * 4. only a document that never had a slug derives one from `sourceField`.
 */
export const keepOrDeriveSlug =
  (sourceField: string): FieldHook =>
  async (args) => {
    const { value, previousValue, operation, collection, originalDoc, data, field, req } = args
    if (isNonBlank(value)) return value
    if (value !== undefined && value !== previousValue) return deriveSlug(sourceField)(args)
    if (isNonBlank(previousValue)) return previousValue
    const id = originalDoc?.id ?? data?.id
    if (operation === 'update' && collection?.versions?.drafts && id != null) {
      const published = await req.payload.db.findOne({
        collection: collection.slug,
        where: { id: { equals: id } },
        locale: req.locale ?? undefined,
        req,
      })
      const name = 'name' in field && field.name ? field.name : 'slug'
      const publishedSlug = (published as Record<string, unknown> | null)?.[name]
      if (isNonBlank(publishedSlug)) return publishedSlug
    }
    return deriveSlug(sourceField)(args)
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
 * The derive hook runs twice. Payload runs a field's `beforeValidate` hooks BEFORE its
 * create/update access, so for a non-admin the access guard deletes the value that
 * `beforeValidate` derived (and the stored slug, if any, is restored as the fallback).
 * The `beforeChange` pass (`keepOrDeriveSlug`) runs after access. It keeps the slug the
 * document already has (stored, or published when the latest draft lacks one) and derives
 * one only for a document that never had a slug. An editor still cannot choose or change
 * the slug: whatever they send is deleted by the guard first, and an existing slug is
 * never replaced, also on a version restore or the publish of a slugless draft.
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
      beforeValidate: [deriveSlug(sourceField)],
      beforeChange: [keepOrDeriveSlug(sourceField)],
      ...hooks,
    },
  } as TextField
}
