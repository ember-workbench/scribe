import type { TOC } from '@ember/component/template-only'
import { on } from '@ember/modifier'

export interface PaletteBackdropSignature {
  Args: { onClose: () => void }
}

/** The page behind the palette. A click on it closes the palette, as Escape does. */
const PaletteBackdrop: TOC<PaletteBackdropSignature> = <template>
  <div class='scribe-palette-backdrop' {{on 'click' @onClose}}></div>
</template>

export default PaletteBackdrop
