import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { Button, Input, Label } from "@permitzip/bim-ui";
import { bannerSchema, defaultBanner } from "../banner-schema.ts";

export function setupBanner(isCreator, onChange) {
  const root = createRoot(document.getElementById("eyebrow"));
  let current = defaultBanner;
  let editing = false;

  function field(key, label, options) {
    const id = "banner-" + key;
    return h(
      "div",
      { className: "banner-field" },
      h(Label, { htmlFor: id }, label),
      h(Input, {
        id,
        autoComplete: "off",
        defaultValue: current[key],
        ...options,
        onChange(event) {
          const input = event.target;
          const value = key === "title" && !input.value.trim() ? defaultBanner.title : input.value;
          const result = bannerSchema.safeParse({ ...current, [key]: value });
          input.setCustomValidity(result.success ? "" : "Use plain text for the lobby banner.");
          if (result.success) show(result.data);
        },
      }),
    );
  }

  function render() {
    root.render(
      h(
        "div",
        { className: "meeting-banner" },
        h(
          "div",
          { className: "banner-preview" },
          h(
            "svg",
            { viewBox: "0 0 40 24", fill: current.accent, "aria-hidden": true },
            h("path", { d: "M9 0h7L7 24H0zm12 0h7l-9 24h-7zm12 0h7l-9 24h-7z" }),
          ),
          h(
            "div",
            { className: "banner-text" },
            h("strong", null, current.title),
            current.tagline && h("small", null, current.tagline),
          ),
          isCreator &&
            h(
              Button,
              {
                type: "button",
                variant: "outline",
                size: "sm",
                "aria-expanded": editing,
                "aria-controls": "banner-fields",
                onClick() {
                  const invalid = document.querySelector("#banner-fields input:invalid");
                  if (editing && invalid) return invalid.reportValidity();
                  editing = !editing;
                  render();
                },
              },
              editing ? "Done" : "Edit banner",
            ),
        ),
        isCreator &&
          h(
            "div",
            { id: "banner-fields", hidden: !editing },
            field("title", "Banner title", { maxLength: 40, placeholder: defaultBanner.title }),
            field("accent", "Accent", { type: "color" }),
            field("tagline", "Tagline", { maxLength: 70, placeholder: "Optional" }),
          ),
      ),
    );
  }

  function show(value) {
    const result = bannerSchema.safeParse(value);
    if (!result.success) throw new Error("This meeting has an invalid banner.");
    current = result.data;
    render();
    onChange(current);
  }

  render();
  return { read: () => current, show };
}
