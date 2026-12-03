# YAML include examples

Start with the guide's [toc.yaml](shared/input/ru/guide/toc.yaml) and compare it with the
[expanded navigation](shared/expected/guide.yaml). Both the Markdown build's `toc.yaml`
and the static build's `toc.js` must contain that navigation.

| Source file | What it contributes |
| --- | --- |
| [shared/header.yaml](shared/input/shared/header.yaml) | Imports the left menu and declares the controls on the right. |
| [menus/left.yaml](shared/input/shared/menus/left.yaml) | Uses the section name for the help link, shows Reference conditionally, and imports the dropdown entries. |
| [menus/resource links.yaml](shared/input/shared/menus/resource%20links.yaml) | Supplies the nested Status link. The filename contains a space. |
| [shared/footer.yaml](shared/input/shared/footer.yaml) | Supplies the footer's Help link. |

The [overview](shared/input/ru/presets.yaml) and [guide](shared/input/ru/guide/presets.yaml)
use the same fragments from different depths. Compare their [overview](shared/expected/overview.yaml)
and [guide](shared/expected/guide.yaml) results. With `--no-template`, both produce the
[same expanded YAML with the original expressions](shared/expected/no-template.yaml).

The [second project](second-project/input/toc.yaml) uses its own footer. The test copies
the same shared fragment directory into that project's build input, then compares the output
with its [expected navigation](second-project/expected.yaml). It also checks the rendered
help link under each project's publication prefix.

The [Russian TOC](translation/input/ru/toc.yaml) and [English TOC](translation/input/en/toc.yaml)
each import a header and a nested list of links. `translate seed` reads both menus to pair
[Обзор](translation/input/menus/ru/links.yaml) with [Overview](translation/input/menus/en/links.yaml).
A subsequent `translate --dry-run` writes the approved English text directly into the output TOC.

Each [error example](errors) is a separate build input. In the [outside](errors/outside)
case the target exists beside the input directory. In the [missing](errors/missing) case
the target is absent. The other cases show a cycle, a directory target, malformed YAML,
and header or footer values of the wrong type.

For the project configuration, trace the [source .yfm](../yfm-config-includes/expanded/input/.yfm)
through [project.yaml](../yfm-config-includes/expanded/input/shared/project.yaml). The YAML merge
imports search defaults and the local setting overrides the default boolean. Compare the
[expected configuration](../yfm-config-includes/expanded/expected.yaml) with the output
`.yfm` and the manifest's `yfmConfig`. The [literal example](../yfm-config-includes/literal/input/.yfm)
preserves a comment and a quoted tag byte for byte.
