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
import { useEffect, useRef, useState, type FormEvent } from "react";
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

/** The fields a validation error can point at (their element ids are `edit-<name>`). */
type InvalidField = "name" | "prep" | "cook" | "total";

/** The id of the error message; invalid fields reference it with `aria-describedby`. */
const ERROR_ID = "edit-error";

/**
 * One labelled single-line field; keeps the form below short.
 * `invalid` marks it for assistive technology (`aria-invalid`) and links it to the
 * error message (`aria-describedby`), so the message is read when the field is focused.
 */
function Field(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  invalid?: boolean;
  // Only announced (`aria-required`), not the native `required`: the form has `noValidate`
  // and checks the values itself, so the browser must not show its own bubble.
  required?: boolean;
}) {
  return (
    <label>
      {props.label}
      <input
        id={props.id}
        type={props.type ?? "text"}
        value={props.value}
        min={props.type === "number" ? 0 : undefined}
        aria-required={props.required ? true : undefined}
        aria-invalid={props.invalid ? true : undefined}
        aria-describedby={props.invalid ? ERROR_ID : undefined}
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
  // Which field the error is about (null = no single field, e.g. a server error).
  const [invalid, setInvalid] = useState<InvalidField | null>(null);
  const [failures, setFailures] = useState(0);
  const [saving, setSaving] = useState(false);
  // Focus targets: the heading when the form opens, the error text after a failed save.
  const heading = useRef<HTMLHeadingElement>(null);
  const errorText = useRef<HTMLParagraphElement>(null);

  // Once, when the form opens: move focus to its heading (the "Edit" button that opened it
  // is hidden now), so keyboard and screen reader users land on the form.
  useEffect(() => {
    heading.current?.focus();
  }, []);

  // After a failed save, move focus to the first invalid field, or to the error text if no
  // single field is to blame. The effect runs after the error was rendered.
  // `failures` counts failed saves: the same message twice in a row must move focus twice.
  useEffect(() => {
    if (failures === 0) return;
    if (invalid) document.getElementById(`edit-${invalid}`)?.focus();
    else errorText.current?.focus();
  }, [failures, invalid]);

  /** Show an error and remember which field it is about (null = none in particular). */
  function fail(message: string, field: InvalidField | null) {
    setInvalid(field);
    setError(message);
    setFailures((count) => count + 1);
  }

  /** Validate, then send the recipe and/or the tags and note. */
  async function save(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setInvalid(null);

    // Build the recipe first, so a typo in a number is reported before anything is sent.
    let recipeBody: Recipe | null = null;
    if (editsRecipe) {
      // Checked in the order of the fields on screen, so the first invalid one gets focus.
      if (name.trim() === "") {
        fail("The recipe needs a name.", "name");
        return;
      }
      const durations = [minutesToIso(prep), minutesToIso(cook), minutesToIso(total)];
      const badTime = durations.findIndex((value) => value === undefined);
      if (badTime !== -1) {
        fail(
          "Times must be whole numbers of minutes.",
          (["prep", "cook", "total"] as const)[badTime] ?? null,
        );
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
      fail(caught instanceof Error ? caught.message : "Could not save.", null);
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
      <h3 tabIndex={-1} ref={heading}>
        Edit
      </h3>
      {editsRecipe && (
        <>
          <Field
            id="edit-name"
            label="Recipe name"
            value={name}
            onChange={setName}
            required
            invalid={invalid === "name"}
          />
          <label>
            Description
            <textarea
              value={description}
              rows={2}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          <Field id="edit-image" label="Image address" value={image} onChange={setImage} />
          <Field
            id="edit-yield"
            label="Yield (e.g. 4 servings)"
            value={recipeYield}
            onChange={setRecipeYield}
          />
          <div className="edit-times">
            <Field
              id="edit-prep"
              label="Prep time (minutes)"
              type="number"
              value={prep}
              onChange={setPrep}
              invalid={invalid === "prep"}
            />
            <Field
              id="edit-cook"
              label="Cook time (minutes)"
              type="number"
              value={cook}
              onChange={setCook}
              invalid={invalid === "cook"}
            />
            <Field
              id="edit-total"
              label="Total time (minutes)"
              type="number"
              value={total}
              onChange={setTotal}
              invalid={invalid === "total"}
            />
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
      <Field id="edit-tags" label="Tags (separated by commas)" value={tags} onChange={setTags} />
      <label>
        Note
        <textarea value={note} rows={3} onChange={(event) => setNote(event.target.value)} />
      </label>
      {error && (
        // tabIndex -1: focusable by code (see the effect above) for errors without a field.
        <p id={ERROR_ID} className="error" role="alert" tabIndex={-1} ref={errorText}>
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
