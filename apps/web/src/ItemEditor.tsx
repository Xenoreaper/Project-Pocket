/**
 * The edit form of the detail view (issue #10): the recipe fields, the tags and the
 * note of one saved page.
 *
 * Lists are plain text areas, because that is the simplest thing that is usable:
 * one ingredient per line; one step per line, where a line starting with "# " names
 * the section of the steps below it. Durations are entered in minutes.
 *
 * Saving sends up to two requests: `PUT .../recipe` (marks the recipe "done", i.e.
 * confirmed) and `PATCH /api/items/{id}` (tags and note). Server messages for invalid
 * input (HTTP 422) are shown above the buttons.
 */
import type { Recipe, SyncedItem } from "@project-pocket/shared/api";
import { useState, type FormEvent } from "react";
import {
  isoToMinutes,
  minutesToIso,
  stepsToText,
  textToLines,
  textToSteps,
  textToTags,
} from "./itemFormat";
import { AuthExpiredError, saveRecipe, updateItem } from "./pocketApi";

interface ItemEditorProps {
  /** The item being edited (its tags and note fill the form). */
  item: SyncedItem;
  /** The current recipe, or null if there is none yet (a failed page): the form starts empty. */
  recipe: Recipe | null;
  /** Returns a valid token (renewing it if needed); throws AuthExpiredError. */
  getToken: () => Promise<string>;
  /** Called when the login is no longer valid; the parent shows the login. */
  onExpired: (message: string) => void;
  /**
   * Called as soon as the recipe is stored (before tags and note are sent), so the
   * parent can reload it even if the second request fails.
   */
  onRecipeSaved: () => void;
  /** Called after everything was saved, with the item as stored; the form closes. */
  onSaved: (item: SyncedItem) => void;
  /** Called by Cancel; nothing is sent. */
  onCancel: () => void;
}

/** One labelled single-line field; keeps the form below short. */
function Field(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
}) {
  return (
    <label>
      {props.label}
      <input
        type={props.type ?? "text"}
        value={props.value}
        min={props.type === "number" ? 0 : undefined}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </label>
  );
}

/** The edit form: recipe fields (only for the category Recipes), tags and note. */
export default function ItemEditor({
  item,
  recipe,
  getToken,
  onExpired,
  onRecipeSaved,
  onSaved,
  onCancel,
}: ItemEditorProps) {
  // Only recipe pages have a recipe; other categories can still edit tags and note.
  const editsRecipe = item.category === "recipes";
  // Every field is kept as text while it is edited and converted on Save.
  const [name, setName] = useState(recipe?.name ?? item.title);
  const [description, setDescription] = useState(recipe?.description ?? "");
  const [image, setImage] = useState(recipe?.image ?? "");
  const [recipeYield, setRecipeYield] = useState(recipe?.recipeYield ?? "");
  const [prep, setPrep] = useState(isoToMinutes(recipe?.prepTime ?? null));
  const [cook, setCook] = useState(isoToMinutes(recipe?.cookTime ?? null));
  const [total, setTotal] = useState(isoToMinutes(recipe?.totalTime ?? null));
  const [ingredients, setIngredients] = useState((recipe?.ingredients ?? []).join("\n"));
  const [steps, setSteps] = useState(stepsToText(recipe?.steps ?? []));
  const [tags, setTags] = useState(item.tags.join(", "));
  const [note, setNote] = useState(item.note);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  /** Validate, then send the recipe and/or the tags and note. */
  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);

    // Build the recipe first, so a typo in a number is reported before anything is sent.
    let recipeBody: Recipe | null = null;
    if (editsRecipe) {
      const durations = [minutesToIso(prep), minutesToIso(cook), minutesToIso(total)];
      if (durations.includes(undefined)) {
        setError("Times must be whole numbers of minutes.");
        return;
      }
      if (name.trim() === "") {
        setError("The recipe needs a name.");
        return;
      }
      // A page without a recipe (e.g. failed) that the user only wants to tag must not get
      // an empty "confirmed" recipe: skip it until some content is typed.
      const hasContent = recipe !== null || ingredients.trim() !== "" || steps.trim() !== "";
      if (hasContent)
        recipeBody = {
          name: name.trim(),
          description: description.trim() || null,
          image: image.trim() || null,
          ingredients: textToLines(ingredients),
          steps: textToSteps(steps),
          recipeYield: recipeYield.trim() || null,
          prepTime: durations[0] ?? null,
          cookTime: durations[1] ?? null,
          totalTime: durations[2] ?? null,
          // The server sets the real value ("manual"); this only satisfies the type.
          source: "manual",
        };
    }

    setSaving(true);
    try {
      const token = await getToken();
      // The recipe first: its validation errors are the likeliest ones.
      if (recipeBody) {
        await saveRecipe(token, item.id, recipeBody);
        onRecipeSaved();
      }
      const newTags = textToTags(tags);
      // Send tags/note only if they changed, so a pure recipe edit leaves `updatedAt` alone.
      const changed = newTags.join("\n") !== item.tags.join("\n") || note !== item.note;
      let saved = item;
      if (changed) {
        try {
          saved = await updateItem(token, item.id, { tags: newTags, note });
        } catch (caught: unknown) {
          // Say what did work: the recipe is stored already, and a retry sends it again.
          if (recipeBody && !(caught instanceof AuthExpiredError)) {
            const reason = caught instanceof Error ? caught.message : "Unknown error.";
            throw new Error(`The recipe was saved, but tags and note were not: ${reason}`, {
              cause: caught,
            });
          }
          throw caught;
        }
      }
      onSaved(saved);
    } catch (caught: unknown) {
      if (caught instanceof AuthExpiredError) {
        onExpired(caught.message);
        return;
      }
      setError(caught instanceof Error ? caught.message : "Could not save.");
      setSaving(false);
    }
  }

  return (
    <form
      className="card edit-form"
      noValidate
      onSubmit={(event) => void save(event)}
      aria-label="Edit"
    >
      <h3>Edit</h3>
      {editsRecipe && (
        <>
          <Field label="Recipe name" value={name} onChange={setName} />
          <label>
            Description
            <textarea
              value={description}
              rows={2}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <Field label="Image address" value={image} onChange={setImage} />
          <Field label="Yield (e.g. 4 servings)" value={recipeYield} onChange={setRecipeYield} />
          <div className="edit-times">
            <Field label="Prep time (minutes)" type="number" value={prep} onChange={setPrep} />
            <Field label="Cook time (minutes)" type="number" value={cook} onChange={setCook} />
            <Field label="Total time (minutes)" type="number" value={total} onChange={setTotal} />
          </div>
          <label>
            Ingredients (one per line)
            <textarea
              value={ingredients}
              rows={8}
              onChange={(event) => setIngredients(event.target.value)}
            />
          </label>
          <label>
            Steps (one per line; a line starting with # starts a section)
            <textarea value={steps} rows={10} onChange={(event) => setSteps(event.target.value)} />
          </label>
        </>
      )}
      <Field label="Tags (separated by commas)" value={tags} onChange={setTags} />
      <label>
        Note
        <textarea value={note} rows={3} onChange={(event) => setNote(event.target.value)} />
      </label>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="edit-actions">
        <button type="submit" className="btn-primary" disabled={saving}>
          {saving ? "Saving…" : "Save"}
        </button>
        <button type="button" className="btn-secondary" onClick={onCancel} disabled={saving}>
          Cancel
        </button>
      </div>
    </form>
  );
}
