// Walk the JSX returned by a command, without mounting the native Raycast UI.
interface Props {
  id?: string;
  title?: string;
  children?: unknown;
  actions?: unknown;
  target?: { type: (props: unknown) => unknown; props: unknown };
  onChange?: (value: unknown) => void;
  onAction?: () => Promise<void>;
  onSubmit?: () => Promise<void>;
}

export function pushedView(root: unknown, title: string) {
  const action = controls(root).find(
    (c) => c.title?.startsWith(title) && c.target,
  );
  if (!action?.target) throw new Error(`Missing push action: ${title}`);
  const { type, props } = action.target;
  return () => type(props);
}

export function controls(node: unknown): Props[] {
  if (Array.isArray(node)) return node.flatMap(controls);
  if (!node || typeof node !== "object" || !("props" in node)) return [];
  const props = node.props as Props;
  return [props, ...controls(props.children), ...controls(props.actions)];
}

export function changeField(form: unknown, id: string, value: unknown) {
  const field = controls(form).find((control) => control.id === id);
  if (!field?.onChange) throw new Error(`Missing form field: ${id}`);
  field.onChange(value);
}
