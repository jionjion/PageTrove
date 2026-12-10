import type { Root } from 'mdast';
import { visit } from 'unist-util-visit';

/** GFM 有时把裸域名右侧的中文标点和整句正文当成主机名；仅修剪这种自动链接。 */
export function remarkBareHostPunctuation() {
  return (tree: Root, file: { toString(): string }) => {
    const source = file.toString();
    visit(tree, 'link', (node, index, parent) => {
      if (index === undefined || !parent || node.children.length !== 1) return;
      const label = node.children[0];
      if (label.type !== 'text') return;
      const start = node.position?.start.offset;
      if (start !== undefined && ['[', '<'].includes(source[start])) return;
      const value = label.value;
      if (node.url !== value && node.url !== 'http://' + value) return;
      const host =
        /^(?:https?:\/\/|www\.)[a-z\d-]+(?:\.[a-z\d-]+)+(?::\d+)?(?=[。：），；！？、」』》】])/i.exec(
          value,
        )?.[0];
      if (!host) return;
      label.value = host;
      node.url = /^www\./i.test(host) ? 'http://' + host : host;
      const tail = value.slice(host.length);
      const next = parent.children[index + 1];
      if (next?.type === 'text') {
        next.value = tail + next.value;
      } else {
        parent.children.splice(index + 1, 0, {
          type: 'text',
          value: tail,
        });
      }
    });
  };
}
