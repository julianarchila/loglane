<script setup lang="ts">
import { isolateHistory } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { type AttributeLookup, sqlEditorExtensions } from "~/utils/telemetry/sql-editor";

// A SQL editor over `v-model`. Text set from outside (an example, the browser's Back) is an edit like any other, so
// one undo brings back what it replaced.
const props = defineProps<{ attributes: AttributeLookup }>();
const text = defineModel<string>({ required: true });

const root = useTemplateRef<HTMLElement>("root");
let view: EditorView | null = null;

onMounted(() => {
  if (!root.value) return;
  view = new EditorView({
    parent: root.value,
    state: EditorState.create({
      doc: text.value,
      extensions: [
        sqlEditorExtensions({
          attributes: (search) => props.attributes(search),
          label: "SQL",
          placeholder: "SELECT service, COUNT(*) AS events FROM events GROUP BY service",
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) text.value = update.state.doc.toString();
        }),
      ],
    }),
  });
});
onBeforeUnmount(() => view?.destroy());

watch(text, (next) => {
  if (!view || next === view.state.doc.toString()) return;
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next }, annotations: isolateHistory.of("full") });
});

function insert(value: string) {
  if (!view) return;
  view.dispatch(view.state.replaceSelection(value));
  view.focus();
}
defineExpose({ insert });
</script>

<template>
  <div ref="root" />
</template>
