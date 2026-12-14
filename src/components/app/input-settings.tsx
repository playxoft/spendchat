"use client";

import { useState } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { InputModeForm } from "./input-mode-form";
import { ComposerDensityForm } from "./composer-density-form";
import type { ComposerDensity, InputMode } from "@/lib/validation";

/**
 * Settings → Input: the two settings that change the composer's shape.
 *
 * Density comes first, with whole-composer previews; the input layout under it
 * previews only the field row, since that's all it changes. They are separate
 * saves, but the density previews render at the layout *selected* below — not
 * the saved one — so a click there shows up in the whole composer before either
 * card is saved, rather than a picture of a composer nobody has.
 */
export function InputSettings({
  inputMode,
  density,
  preview,
}: {
  inputMode: InputMode;
  density: ComposerDensity;
  /** What the previews need to render the composer the way this workspace
   *  actually sees it, rather than a hardcoded currency and a frozen date. */
  preview: { symbol: string; locale: string; today: string };
}) {
  const [selectedMode, setSelectedMode] = useState<InputMode>(inputMode);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          {/* The "Unavailable on mobile" badge lives on the Expanded option
              itself (see `ComposerDensityForm`) — that's the thing that's
              actually unavailable, and putting it there means the user reads it
              exactly where they'd otherwise tap. */}
          <CardTitle>Composer density</CardTitle>
          <CardDescription>
            Choose how much room the composer’s controls take. Applies to every
            profile and workspace, on any device you sign in from.{" "}
            <span className="md:hidden">
              Phones always use <strong className="font-medium">Compact</strong> —
              Expanded spends a second row on the category slider, which is
              desktop-only — so this setting changes what you see on a larger
              screen, not here.
            </span>
            <span className="hidden md:inline">
              Phones always use Compact regardless of what you pick here.
            </span>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ComposerDensityForm density={density} inputMode={selectedMode} preview={preview} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Transaction input</CardTitle>
          <CardDescription>
            Choose how the composer at the bottom of the tracker lays out its
            fields when you add a transaction.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <InputModeForm inputMode={inputMode} onSelectedChange={setSelectedMode} preview={preview} />
        </CardContent>
      </Card>
    </div>
  );
}
