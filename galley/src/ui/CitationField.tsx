import { Component, createRef, type ClipboardEvent } from "react";
import type { ReferenceItem, ReferenceStyleId } from "../types";
import { renderCitations } from "../citations";

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function citationHtml(value: string, references: ReferenceItem[], style: ReferenceStyleId): string {
  let html = "";
  let last = 0;
  for (const match of value.matchAll(/\{\{c:([^}]+)\}\}/g)) {
    const index = match.index ?? 0;
    html += escapeHtml(value.slice(last, index)).replace(/\n/g, "<br>");
    const id = match[1];
    const label = renderCitations(`{{c:${id}}}`, references, style).trim() || "?";
    html += `<span data-cite="${escapeHtml(id)}" contenteditable="false" class="cite-chip">${escapeHtml(label)}</span>`;
    last = index + match[0].length;
  }
  html += escapeHtml(value.slice(last)).replace(/\n/g, "<br>");
  return html;
}

export function textFromCiteField(root: HTMLElement): string {
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node.textContent || "").replace(/\u00a0/g, " ");
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.dataset.cite) {
      out += `{{c:${node.dataset.cite}}}`;
      return;
    }
    if (node.tagName === "BR") {
      out += "\n";
      return;
    }
    const block = node.tagName === "DIV" || node.tagName === "P";
    if (block && out && !out.endsWith("\n")) out += "\n";
    node.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  return out.replace(/\n+$/, "");
}

type Props = {
  value: string;
  references: ReferenceItem[];
  style: ReferenceStyleId;
  onChange: (value: string) => void;
  rows?: number;
  label: string;
};

export class CitationField extends Component<Props> {
  field = createRef<HTMLDivElement>();

  shouldComponentUpdate(next: Props): boolean {
    const element = this.field.current;
    if (!element || document.activeElement !== element) return true;
    return textFromCiteField(element) !== next.value;
  }

  componentDidMount(): void {
    this.paint();
  }

  componentDidUpdate(): void {
    this.paint();
  }

  paint(): void {
    const element = this.field.current;
    if (!element) return;
    if (document.activeElement === element && textFromCiteField(element) === this.props.value) return;
    const html = citationHtml(this.props.value, this.props.references, this.props.style);
    if (element.innerHTML !== html) element.innerHTML = html;
  }

  emit = () => {
    const element = this.field.current;
    if (element) this.props.onChange(textFromCiteField(element));
  };

  paste = (event: ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData.getData("text/plain");
    event.preventDefault();
    const selection = window.getSelection();
    if (!selection || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    range.deleteContents();
    range.insertNode(document.createTextNode(text));
    range.collapse(false);
    this.emit();
  };

  render() {
    const rows = this.props.rows ?? 6;
    return (
      <div
        ref={this.field}
        className="cite-field"
        contentEditable
        role="textbox"
        aria-label={this.props.label}
        aria-multiline="true"
        style={{ minHeight: `${Math.max(rows, 2) * 1.35}rem` }}
        onPaste={this.paste}
        onInput={this.emit}
        onBlur={this.emit}
    />
  );
  }
}
