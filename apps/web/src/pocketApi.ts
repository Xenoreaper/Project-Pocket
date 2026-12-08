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
  isAuthConfig,
  isItemListResponse,
  isLoginResponse,
  isRecipeResponse,
  recipeRoute,
  type AuthConfig,
  type Credentials,
  type ItemListResponse,
  type LoginResponse,
  type RecipeResponse,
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

/**
 * `GET /api/items`: one page of the logged-in user's synced pages, newest first.
 *
 * @throws AuthExpiredError when the server refuses the token (HTTP 401)
 * @throws ApiError for other failures
 */
export async function fetchItems(
  token: string,
  limit: number,
  offset: number,
): Promise<ItemListResponse> {
  let body: unknown;
  try {
    body = await request(`${API_ROUTES.items}?limit=${limit}&offset=${offset}`, {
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
