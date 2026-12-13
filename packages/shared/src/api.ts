/**
 * The REST API contract between the clients and the backend.
 *
 * The backend owns the contract (see `backend/app/api/*.py` and the generated
 * docs at `/docs`). This file mirrors the JSON shapes in TypeScript, so the
 * extension and the web app use the same names and cannot drift apart.
 *
 * Responses come from the network, so they are untrusted at runtime: the `is…`
 * guards check a response before a client relies on it, the same way
 * `isSavedPage` checks data read back from extension storage.
 *
 * Import from `@project-pocket/shared/api`. This is a separate entry point
 * because this file builds on the main module, and re-exporting it from there
 * would create a circular import.
 */
import { isCategoryId, type CategoryId, type PageSnapshot, type SavedPage } from "./index";

/** Paths of the backend endpoints, relative to the server's base URL. */
export const API_ROUTES = {
  health: "/api/health",
  authConfig: "/api/auth/config",
  register: "/api/auth/register",
  login: "/api/auth/login",
  logout: "/api/auth/logout",
  me: "/api/auth/me",
  items: "/api/items",
  // `PATCH` edits tags and note of one item, `DELETE` removes it (204); use `itemRoute(id)`.
  item: "/api/items/{item_id}",
  // `{item_id}` is a placeholder; use `recipeRoute(id)` to fill it in.
  itemRecipe: "/api/items/{item_id}/recipe",
  // `POST` queues one item for extraction again; use `extractRoute(id)`.
  itemExtract: "/api/items/{item_id}/extract",
  // Categories and tags the user has, for the filter selects.
  itemFacets: "/api/items/facets",
  // `GET` downloads Mealie JSON, `POST` sends the recipe to Mealie; see `mealieExportRoute`.
  itemMealieExport: "/api/items/{item_id}/export/mealie",
  itemCsvExport: "/api/items/{item_id}/export/csv",
  // `POST` merges the ingredients of several recipes; `?format=markdown` downloads a checklist.
  shoppingList: "/api/shopping-list",
} as const;

/** Fill the `{item_id}` placeholder of a route template for one item. */
function fillItemRoute(template: string, itemId: string): string {
  return template.replace("{item_id}", encodeURIComponent(itemId));
}

/** Path of `PATCH` and `DELETE /api/items/{id}` for one item. */
export function itemRoute(itemId: string): string {
  return fillItemRoute(API_ROUTES.item, itemId);
}

/** Path of `GET` and `PUT /api/items/{id}/recipe` for one item. */
export function recipeRoute(itemId: string): string {
  return fillItemRoute(API_ROUTES.itemRecipe, itemId);
}

/**
 * Path of the Mealie export of one item: `GET` downloads the schema.org JSON,
 * `POST` sends the recipe to the Mealie instance configured on the server.
 */
export function mealieExportRoute(itemId: string): string {
  return fillItemRoute(API_ROUTES.itemMealieExport, itemId);
}

/** Path of `GET /api/items/{id}/export/csv` for one item. */
export function csvExportRoute(itemId: string): string {
  return fillItemRoute(API_ROUTES.itemCsvExport, itemId);
}

/** Path of `POST /api/shopping-list`; `"markdown"` adds `?format=markdown` (a file download). */
export function shoppingListRoute(format: "json" | "markdown" = "json"): string {
  return format === "markdown"
    ? `${API_ROUTES.shoppingList}?format=markdown`
    : API_ROUTES.shoppingList;
}

/**
 * Path of `POST /api/items/{id}/extract` for one item.
 *
 * @param discardEdit true adds `?discard_edit=true`: the user confirmed that their
 *   edited ("done") recipe may be thrown away. Without it the server answers 409.
 */
export function extractRoute(itemId: string, discardEdit = false): string {
  const path = API_ROUTES.itemExtract.replace("{item_id}", encodeURIComponent(itemId));
  return discardEdit ? `${path}?discard_edit=true` : path;
}

/** Prefix of tokens from a local login. Keycloak tokens are JWTs without it. */
export const LOCAL_TOKEN_PREFIX = "pkt_";

/** What a client needs to start a Keycloak login (`GET /api/auth/config`). */
export interface OidcConfig {
  issuer: string;
  clientId: string;
}

/**
 * How users log in on a server:
 * - `local`: Pocket's own accounts, with the username/password form;
 * - `keycloak`: the Keycloak login from `oidc`, next to local accounts;
 * - `ldap`: the same username/password form, checked against an LDAP directory.
 */
export const AUTH_PROVIDERS = ["local", "keycloak", "ldap"] as const;

/** One of {@link AUTH_PROVIDERS}. */
export type AuthProvider = (typeof AUTH_PROVIDERS)[number];

/** The login options a server offers. `oidc` is null without Keycloak. */
export interface AuthConfig {
  provider: AuthProvider;
  registrationEnabled: boolean;
  oidc: OidcConfig | null;
}

/** Body of `POST /api/auth/register` and `POST /api/auth/login`. */
export interface Credentials {
  username: string;
  password: string;
}

/** Public view of a user (`GET /api/auth/me`). */
export interface ApiUser {
  id: string;
  displayName: string;
}

/** Response of `POST /api/auth/login`; `token` goes into `Authorization: Bearer`. */
export interface LoginResponse {
  token: string;
  /** ISO-8601 UTC timestamp. */
  expiresAt: string;
  user: ApiUser;
}

/**
 * Body of `POST /api/items`: one page from the extension.
 *
 * It is a `SavedPage` without the local-only fields (`id`, `sync`) plus the
 * category label, because the server does not know custom categories. Optional
 * fields are left out instead of being sent as null.
 */
export interface SyncItemPayload {
  url: string;
  title: string;
  favicon?: string;
  description?: string;
  siteName?: string;
  canonicalUrl?: string;
  lang?: string;
  category: CategoryId;
  categoryLabel: string;
  tags: string[];
  note: string;
  snapshot: PageSnapshot;
  savedAt: string;
  updatedAt: string;
}

/**
 * An item as the server returns it. The snapshot is left out to keep lists
 * small, and absent optional fields arrive as null.
 */
export interface SyncedItem {
  id: string;
  url: string;
  title: string;
  favicon: string | null;
  description: string | null;
  siteName: string | null;
  canonicalUrl: string | null;
  lang: string | null;
  category: CategoryId;
  categoryLabel: string;
  tags: string[];
  note: string;
  savedAt: string;
  updatedAt: string;
  /** When the server last accepted a newer version of this item. */
  syncedAt: string;
  /**
   * State of the server's extraction: "pending" (queued or running in the
   * background), "ok", "failed", "not_applicable" or "done" (the user edited the
   * recipe and so confirmed it; protected from re-extraction); null for items saved
   * before extraction existed (the server queues those).
   */
  extractionStatus: string | null;
  /**
   * Summary for the list badge (optional: older servers omit it), so the list need not load recipes. Only set when
   * `extractionStatus` is "ok" or "done": where the recipe came from.
   */
  recipeSource?: RecipeSourceKind | null;
  /**
   * What the stored recipe lacks: "no_steps", "no_ingredients", "missing_amounts".
   * Empty if nothing is missing or there is no recipe.
   */
  recipeProblems?: string[];
  /** The short reason of a failed extraction; null for every other status. */
  extractionError?: string | null;
}

/** Where a recipe came from: the page's own data, the LLM fallback or the user. */
export type RecipeSourceKind = "script" | "llm" | "manual";

/** One instruction step of a recipe; `section` is a HowToSection heading, if any. */
export interface RecipeStep {
  text: string;
  section: string | null;
}

/** A recipe extracted by the server, modelled after schema.org/Recipe. */
export interface Recipe {
  name: string;
  description: string | null;
  image: string | null;
  ingredients: string[];
  steps: RecipeStep[];
  recipeYield: string | null;
  /** ISO 8601 duration such as "PT1H30M". */
  prepTime: string | null;
  cookTime: string | null;
  totalTime: string | null;
  /**
   * "script" = read from the page's JSON-LD; "llm" = guessed by the LLM fallback (check
   * it); "manual" = edited or written by the user (the server sets it on save).
   */
  source: "script" | "llm" | "manual";
}

/**
 * Body of `PATCH /api/items/{id}`: the fields a user may edit. A field that is
 * left out stays unchanged.
 */
export interface ItemUpdate {
  tags?: string[];
  note?: string;
}

/**
 * Response of `GET` and `PUT /api/items/{id}/recipe`. `status` is "pending" (still
 * being extracted), "ok", "failed", "not_applicable" or "done" (edited by the user;
 * null if the item was never extracted); `recipe` is set only for "ok" and "done",
 * `error` only for "failed".
 */
export interface RecipeResponse {
  status: string | null;
  recipe: Recipe | null;
  error: string | null;
}

/** Response of `POST /api/items/{id}/export/mealie`: the recipe Mealie created. */
export interface MealiePushResponse {
  /** Mealie's URL slug of the new recipe, e.g. "tomato-soup". */
  slug: string;
}

/** Body of `POST /api/shopping-list`: the IDs of the saved pages to shop for (1 to 50). */
export interface ShoppingListRequest {
  itemIds: string[];
}

/** One merged line of the shopping list. `text` is the whole line ("650 g Mehl"). */
export interface ShoppingLineResponse {
  amount: string | null;
  unit: string | null;
  name: string;
  text: string;
  /** Names of the recipes the line came from. */
  sources: string[];
  /** Display name of the ingredient group; consecutive lines with the same value belong together. */
  group: string;
}

/** An ID that contributed no recipe: "no_recipe" (not extracted) or "not_found". */
export interface SkippedItem {
  itemId: string;
  reason: "no_recipe" | "not_found";
}

/** Response of `POST /api/shopping-list`. */
export interface ShoppingListResponse {
  lines: ShoppingLineResponse[];
  /** Names of the recipes used, in the order of the request. */
  recipes: string[];
  skipped: SkippedItem[];
}

/** Response of `GET /api/items`: one page of results plus the total count. */
export interface ItemListResponse {
  items: SyncedItem[];
  total: number;
}

/** One category in `ItemFacets`: its ID and the label saved with the items. */
export interface CategoryFacet {
  id: string;
  label: string;
}

/** Response of `GET /api/items/facets`: the values the filter selects offer. */
export interface ItemFacets {
  categories: CategoryFacet[];
  tags: string[];
}

/** Is this a plain object whose properties can be read safely? */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Is this a string or null, the shape of an optional field in a response? */
function isNullableString(value: unknown): boolean {
  return value === null || typeof value === "string";
}

/**
 * Build the upload for one saved page.
 *
 * @param page the page from extension storage
 * @param categoryLabel display name of the page's category (see `getCategoryLabel`)
 * @returns the request body for `POST /api/items`
 */
export function toSyncPayload(page: SavedPage, categoryLabel: string): SyncItemPayload {
  const payload: SyncItemPayload = {
    url: page.url,
    title: page.title,
    category: page.category,
    categoryLabel,
    tags: page.tags,
    note: page.note,
    snapshot: page.snapshot,
    savedAt: page.savedAt,
    updatedAt: page.updatedAt,
  };
  // Copy optional fields only if present, so the JSON contains no undefined.
  if (page.favicon !== undefined) payload.favicon = page.favicon;
  if (page.description !== undefined) payload.description = page.description;
  if (page.siteName !== undefined) payload.siteName = page.siteName;
  if (page.canonicalUrl !== undefined) payload.canonicalUrl = page.canonicalUrl;
  if (page.lang !== undefined) payload.lang = page.lang;
  return payload;
}

/** Type guard for `GET /api/auth/config`. */
export function isAuthConfig(value: unknown): value is AuthConfig {
  if (!isRecord(value) || typeof value.registrationEnabled !== "boolean") {
    return false;
  }
  // An unknown provider means the server is newer than this client. Rejecting
  // it is safer than guessing which login form to show.
  if (!AUTH_PROVIDERS.some((provider) => provider === value.provider)) {
    return false;
  }
  return (
    value.oidc === null ||
    (isRecord(value.oidc) &&
      typeof value.oidc.issuer === "string" &&
      typeof value.oidc.clientId === "string")
  );
}

/** Type guard for a user object. */
export function isApiUser(value: unknown): value is ApiUser {
  return isRecord(value) && typeof value.id === "string" && typeof value.displayName === "string";
}

/** Type guard for `POST /api/auth/login`. */
export function isLoginResponse(value: unknown): value is LoginResponse {
  return (
    isRecord(value) &&
    typeof value.token === "string" &&
    typeof value.expiresAt === "string" &&
    isApiUser(value.user)
  );
}

/** Type guard for one item in a response. */
export function isSyncedItem(value: unknown): value is SyncedItem {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.url === "string" &&
    typeof value.title === "string" &&
    isNullableString(value.favicon) &&
    isNullableString(value.description) &&
    isNullableString(value.siteName) &&
    isNullableString(value.canonicalUrl) &&
    isNullableString(value.lang) &&
    isCategoryId(value.category) &&
    typeof value.categoryLabel === "string" &&
    Array.isArray(value.tags) &&
    value.tags.every((tag) => typeof tag === "string") &&
    typeof value.note === "string" &&
    typeof value.savedAt === "string" &&
    typeof value.updatedAt === "string" &&
    typeof value.syncedAt === "string" &&
    isNullableString(value.extractionStatus) &&
    // The three summary fields are optional: an older server does not send them.
    (value.recipeSource === undefined ||
      value.recipeSource === null ||
      value.recipeSource === "script" ||
      value.recipeSource === "llm" ||
      value.recipeSource === "manual") &&
    (value.recipeProblems === undefined ||
      (Array.isArray(value.recipeProblems) &&
        value.recipeProblems.every((problem) => typeof problem === "string"))) &&
    (value.extractionError === undefined || isNullableString(value.extractionError))
  );
}

/** Type guard for one recipe step. */
function isRecipeStep(value: unknown): value is RecipeStep {
  return isRecord(value) && typeof value.text === "string" && isNullableString(value.section);
}

/** Type guard for a recipe. */
export function isRecipe(value: unknown): value is Recipe {
  return (
    isRecord(value) &&
    typeof value.name === "string" &&
    isNullableString(value.description) &&
    isNullableString(value.image) &&
    Array.isArray(value.ingredients) &&
    value.ingredients.every((entry) => typeof entry === "string") &&
    Array.isArray(value.steps) &&
    value.steps.every(isRecipeStep) &&
    isNullableString(value.recipeYield) &&
    isNullableString(value.prepTime) &&
    isNullableString(value.cookTime) &&
    isNullableString(value.totalTime) &&
    (value.source === "script" || value.source === "llm" || value.source === "manual")
  );
}

/** Type guard for `GET /api/items/{id}/recipe`. */
export function isRecipeResponse(value: unknown): value is RecipeResponse {
  return (
    isRecord(value) &&
    isNullableString(value.status) &&
    isNullableString(value.error) &&
    (value.recipe === null || isRecipe(value.recipe))
  );
}

/** Type guard for `POST /api/items/{id}/export/mealie`. */
export function isMealiePushResponse(value: unknown): value is MealiePushResponse {
  return isRecord(value) && typeof value.slug === "string" && value.slug.length > 0;
}

/** Type guard for `POST /api/shopping-list` (JSON format). */
export function isShoppingListResponse(value: unknown): value is ShoppingListResponse {
  const isStringOrNull = (entry: unknown) => entry === null || typeof entry === "string";
  return (
    isRecord(value) &&
    Array.isArray(value.lines) &&
    value.lines.every(
      (line) =>
        isRecord(line) &&
        isStringOrNull(line.amount) &&
        isStringOrNull(line.unit) &&
        typeof line.name === "string" &&
        typeof line.text === "string" &&
        typeof line.group === "string" &&
        Array.isArray(line.sources) &&
        line.sources.every((source) => typeof source === "string"),
    ) &&
    Array.isArray(value.recipes) &&
    value.recipes.every((name) => typeof name === "string") &&
    Array.isArray(value.skipped) &&
    value.skipped.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.itemId === "string" &&
        (entry.reason === "no_recipe" || entry.reason === "not_found"),
    )
  );
}

/** Type guard for `GET /api/items`. */
export function isItemListResponse(value: unknown): value is ItemListResponse {
  return (
    isRecord(value) &&
    Array.isArray(value.items) &&
    value.items.every(isSyncedItem) &&
    typeof value.total === "number"
  );
}

/** Type guard for `GET /api/items/facets`. */
export function isItemFacets(value: unknown): value is ItemFacets {
  return (
    isRecord(value) &&
    Array.isArray(value.categories) &&
    value.categories.every(
      (entry) => isRecord(entry) && typeof entry.id === "string" && typeof entry.label === "string",
    ) &&
    Array.isArray(value.tags) &&
    value.tags.every((tag) => typeof tag === "string")
  );
}

/**
 * Turn an error response into a message for the user.
 *
 * FastAPI sends `{"detail": "..."}` for errors the backend raises, and a list of
 * problems in `detail` when a request fails validation (status 422).
 *
 * @param status HTTP status code
 * @param body parsed JSON body, or undefined if it was not JSON
 * @returns a readable message; never empty
 */
export function apiErrorMessage(status: number, body: unknown): string {
  if (isRecord(body)) {
    if (typeof body.detail === "string") {
      return body.detail;
    }
    const firstProblem: unknown = Array.isArray(body.detail) ? body.detail[0] : undefined;
    if (isRecord(firstProblem) && typeof firstProblem.msg === "string") {
      // `loc` is the path to the bad field, e.g. ["body", "name"]; name the field so
      // the user knows what to fix ("Invalid input: name: String should have...").
      const field = Array.isArray(firstProblem.loc)
        ? firstProblem.loc.filter((part) => part !== "body").join(" ")
        : "";
      return `Invalid input: ${field ? `${field}: ` : ""}${firstProblem.msg}`;
    }
  }
  return `The server answered with HTTP ${status}.`;
}
