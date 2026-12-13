/**
 * Calls to the Pocket backend for login and the item list.
 *
 * All URLs are relative (`/api/...`): nginx (production) or Vite's proxy
 * (development) forwards them to the backend. Response shapes and their
 * runtime checks come from `@project-pocket/shared/api`, the same contract the
 * extension uses.
 */
import {
  API_ROUTES,
  apiErrorMessage,
  csvExportRoute,
  isAuthConfig,
  isItemFacets,
  isItemListResponse,
  isLoginResponse,
  extractRoute,
  isMealiePushResponse,
  itemRoute,
  isRecipeResponse,
  isShoppingListResponse,
  isSyncedItem,
  mealieExportRoute,
  recipeRoute,
  shoppingListRoute,
  type AuthConfig,
  type Credentials,
  type ItemFacets,
  type ItemListResponse,
  type ItemUpdate,
  type LoginResponse,
  type MealiePushResponse,
  type Recipe,
  type RecipeResponse,
  type ShoppingListResponse,
  type SyncedItem,
} from "@project-pocket/shared/api";

/** A request failed. `status` is 0 when the server could not be reached or answered oddly. */
export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** The server refused our token (HTTP 401): the user must log in again. */
export class AuthExpiredError extends Error {
  constructor(message = "Your login has expired. Please log in again.") {
    super(message);
    this.name = "AuthExpiredError";
  }
}

/** Parse a response body as JSON; undefined if it is not JSON. */
async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * Send a request and return the parsed JSON of a successful answer.
 *
 * @throws ApiError for network errors and error statuses
 */
async function request(path: string, init?: RequestInit): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError("The server could not be reached.", 0);
  }
  const body = await readJson(response);
  if (!response.ok) {
    throw new ApiError(apiErrorMessage(response.status, body), response.status);
  }
  return body;
}

/** `GET /api/auth/config`: which login options the server offers. */
export async function fetchAuthConfig(): Promise<AuthConfig> {
  const body = await request(API_ROUTES.authConfig);
  if (!isAuthConfig(body)) {
    throw new ApiError("The server sent an unexpected login configuration.", 0);
  }
  return body;
}

/** `POST /api/auth/login`: log in with a local or LDAP account. */
export async function loginWithPassword(credentials: Credentials): Promise<LoginResponse> {
  const body = await request(API_ROUTES.login, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials),
  });
  if (!isLoginResponse(body)) {
    throw new ApiError("The server sent an unexpected login answer.", 0);
  }
  return body;
}

/**
 * `POST /api/auth/register`: create a local account. The answer (the new user)
 * is not needed: the caller logs in right afterwards.
 *
 * @throws ApiError 403 (registration closed), 409 (name taken), 422 (invalid input)
 */
export async function registerAccount(credentials: Credentials): Promise<void> {
  await request(API_ROUTES.register, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials),
  });
}

/** `POST /api/auth/logout`: invalidate a Pocket token. Best effort, never throws. */
export async function logoutOnServer(token: string): Promise<void> {
  try {
    await fetch(API_ROUTES.logout, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // The local logout must work even when the server is down.
  }
}

/** How the list is ordered. The values are the server's `sort` parameter. */
export type SortOrder = "newest" | "oldest" | "title";

/** The search, filters and sort order of the list. An empty string means "no filter". */
export interface ItemQuery {
  /** Search text (title, URL, note, tags). */
  q: string;
  /** A category ID, e.g. "recipes". */
  category: string;
  /** One tag, compared ignoring case. */
  tag: string;
  sort: SortOrder;
}

/** No filter, newest first: what the list shows at the start. */
export const DEFAULT_QUERY: ItemQuery = { q: "", category: "", tag: "", sort: "newest" };

/** Is any filter set? (The sort order is not a filter.) */
export function hasFilters(query: ItemQuery): boolean {
  return query.q !== "" || query.category !== "" || query.tag !== "";
}

/**
 * `GET /api/items`: one page of the logged-in user's synced pages.
 *
 * Filtering and sorting happen on the server (query parameters), so `total`
 * counts all matches and paging stays correct. Parameters that keep their
 * default are left out of the URL.
 *
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures
 */
export async function fetchItems(
  token: string,
  limit: number,
  offset: number,
  query: ItemQuery = DEFAULT_QUERY,
): Promise<ItemListResponse> {
  // URLSearchParams encodes special characters (&, #, spaces) in the search text.
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (query.q !== "") params.set("q", query.q);
  if (query.category !== "") params.set("category", query.category);
  if (query.tag !== "") params.set("tag", query.tag);
  if (query.sort !== "newest") params.set("sort", query.sort);
  let body: unknown;
  try {
    body = await request(`${API_ROUTES.items}?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new AuthExpiredError();
    throw error;
  }
  if (!isItemListResponse(body)) {
    throw new ApiError("The server sent an unexpected list.", 0);
  }
  return body;
}

/**
 * `GET /api/items/facets`: the categories and tags the user has, for the filter selects.
 *
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures
 */
export async function fetchFacets(token: string): Promise<ItemFacets> {
  let body: unknown;
  try {
    body = await request(API_ROUTES.itemFacets, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new AuthExpiredError();
    throw error;
  }
  if (!isItemFacets(body)) {
    throw new ApiError("The server sent unexpected filter values.", 0);
  }
  return body;
}

/**
 * `GET /api/items/{id}/recipe`: the recipe the server extracted from one saved page.
 *
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures (404 if the item is not the user's)
 */
export async function fetchRecipe(token: string, itemId: string): Promise<RecipeResponse> {
  let body: unknown;
  try {
    body = await request(recipeRoute(itemId), {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new AuthExpiredError();
    throw error;
  }
  if (!isRecipeResponse(body)) {
    throw new ApiError("The server sent an unexpected recipe.", 0);
  }
  return body;
}

/**
 * `POST /api/items/{id}/extract`: queue one saved page for extraction again.
 *
 * The server answers at once with the item, now "pending"; the extraction runs in
 * the background.
 *
 * @param discardEdit true only after the user confirmed that their edited recipe may
 *   be thrown away; without it the server refuses a "done" item with 409
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures (404 if the item is not the user's, 409 if the
 *   recipe was edited and `discardEdit` is false)
 */
export async function requestExtraction(
  token: string,
  itemId: string,
  discardEdit = false,
): Promise<SyncedItem> {
  let body: unknown;
  try {
    body = await request(extractRoute(itemId, discardEdit), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new AuthExpiredError();
    throw error;
  }
  if (!isSyncedItem(body)) {
    throw new ApiError("The server sent an unexpected item.", 0);
  }
  return body;
}

/**
 * `PATCH /api/items/{id}`: change the tags and/or the note of one saved page.
 *
 * @returns the item as the server now stores it
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures (404 if the item is not the user's, 422 for invalid input)
 */
export async function updateItem(
  token: string,
  itemId: string,
  update: ItemUpdate,
): Promise<SyncedItem> {
  let body: unknown;
  try {
    body = await request(itemRoute(itemId), {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(update),
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new AuthExpiredError();
    throw error;
  }
  if (!isSyncedItem(body)) {
    throw new ApiError("The server sent an unexpected item.", 0);
  }
  return body;
}

/**
 * `DELETE /api/items/{id}`: remove one saved page (and its recipe) from the server.
 *
 * The server answers 204 without a body. Only the server copy is removed; the
 * browser extension keeps its own copy (ADR 0012).
 *
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures (404 if the item is not the user's or is already gone)
 */
export async function deleteItem(token: string, itemId: string): Promise<void> {
  try {
    await request(itemRoute(itemId), {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new AuthExpiredError();
    throw error;
  }
}

/**
 * `PUT /api/items/{id}/recipe`: save a recipe the user edited or wrote by hand.
 *
 * The server marks it "done" (confirmed) and protects it from re-extraction.
 *
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures (404, 409 for a non-recipe page, 422 with a readable message)
 */
export async function saveRecipe(
  token: string,
  itemId: string,
  recipe: Recipe,
): Promise<RecipeResponse> {
  let body: unknown;
  try {
    body = await request(recipeRoute(itemId), {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(recipe),
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new AuthExpiredError();
    throw error;
  }
  if (!isRecipeResponse(body)) {
    throw new ApiError("The server sent an unexpected recipe.", 0);
  }
  return body;
}

/** A downloaded file: its bytes and the name the server suggested. */
export interface DownloadedFile {
  blob: Blob;
  filename: string;
}

/**
 * Read the file name from a `Content-Disposition` header.
 *
 * The backend always sends `attachment; filename="..."`. A missing or unusual
 * header falls back to the caller's name, so the browser never saves a file
 * called "download".
 */
function filenameFrom(header: string | null, fallback: string): string {
  const match = header?.match(/filename="([^"]+)"/i);
  return match?.[1] ?? fallback;
}

/**
 * Download one exported recipe file.
 *
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures, e.g. 409 when the item has no recipe
 */
async function download(
  path: string,
  token: string,
  fallbackName: string,
  init: RequestInit = {},
): Promise<DownloadedFile> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
    });
  } catch {
    throw new ApiError("The server could not be reached.", 0);
  }
  if (response.status === 401) throw new AuthExpiredError();
  if (!response.ok) {
    // An error body is small JSON; the successful body is a file and stays a blob.
    throw new ApiError(apiErrorMessage(response.status, await readJson(response)), response.status);
  }
  return {
    blob: await response.blob(),
    filename: filenameFrom(response.headers.get("Content-Disposition"), fallbackName),
  };
}

/** `GET /api/items/{id}/export/mealie`: the recipe as Mealie-compatible JSON. */
export async function downloadMealieExport(token: string, itemId: string): Promise<DownloadedFile> {
  return download(mealieExportRoute(itemId), token, "recipe.mealie.json");
}

/** `GET /api/items/{id}/export/csv`: one recipe as a CSV file. */
export async function downloadRecipeCsv(token: string, itemId: string): Promise<DownloadedFile> {
  return download(csvExportRoute(itemId), token, "recipe.csv");
}

/**
 * `POST /api/items/{id}/export/mealie`: send the recipe to the server's Mealie.
 *
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError when Mealie is not configured (503) or refuses the recipe (502)
 */
export async function sendRecipeToMealie(
  token: string,
  itemId: string,
): Promise<MealiePushResponse> {
  let body: unknown;
  try {
    body = await request(mealieExportRoute(itemId), {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new AuthExpiredError();
    throw error;
  }
  if (!isMealiePushResponse(body)) {
    throw new ApiError("The server sent an unexpected Mealie answer.", 0);
  }
  return body;
}

/** Request options of `POST /api/shopping-list` with the selected item IDs as JSON. */
function shoppingListInit(itemIds: string[]): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ itemIds }),
  };
}

/**
 * `POST /api/shopping-list`: the merged ingredients of several recipes.
 *
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures
 */
export async function fetchShoppingList(
  token: string,
  itemIds: string[],
): Promise<ShoppingListResponse> {
  let body: unknown;
  try {
    const init = shoppingListInit(itemIds);
    body = await request(shoppingListRoute(), {
      ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) throw new AuthExpiredError();
    throw error;
  }
  if (!isShoppingListResponse(body)) {
    throw new ApiError("The server sent an unexpected shopping list.", 0);
  }
  return body;
}

/** `POST /api/shopping-list?format=markdown`: the same list as a Markdown checklist file. */
export async function downloadShoppingListMarkdown(
  token: string,
  itemIds: string[],
): Promise<DownloadedFile> {
  return download(
    shoppingListRoute("markdown"),
    token,
    "shopping-list.md",
    shoppingListInit(itemIds),
  );
}
