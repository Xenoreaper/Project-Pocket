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
  isItemListResponse,
  isLoginResponse,
  isMealiePushResponse,
  mealieExportRoute,
  type AuthConfig,
  type Credentials,
  type ItemListResponse,
  type LoginResponse,
  type MealiePushResponse,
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
): Promise<DownloadedFile> {
  let response: Response;
  try {
    response = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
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
