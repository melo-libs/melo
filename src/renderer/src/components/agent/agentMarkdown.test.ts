import { expect, it } from 'vitest'
import { MarkdownManager } from '@tiptap/markdown'
import { StarterKit } from '@tiptap/starter-kit'
import { agentMarkdown, userMarkdown } from './agentMarkdown'
import type { JSONContent } from '@tiptap/core'
import { agentFilePath } from './agentFiles'

function hrefs(node: JSONContent): string[] {
  return [
    ...(node.marks ?? []).flatMap((mark) =>
      mark.type === 'link' ? [mark.attrs!.href as string] : [],
    ),
    ...(node.content ?? []).flatMap(hrefs),
  ]
}

it('parses file citations with unescaped spaces and balanced parentheses from model replies', () => {
  const names = [
    'Project Notes（讨论稿）_01.pdf',
    'Project Notes (v2) 摘要.pdf',
    '会议记录-终稿.pdf',
  ]
  const source = names.map((name) => `- [${name}](资料/${name})`).join('\n')
  expect(hrefs(agentMarkdown.parse(source)).map(agentFilePath)).toEqual(
    names.map((name) => `资料/${name}`),
  )
})

it('keeps ordinary links, titles, code, escaped examples and incomplete streams unchanged', () => {
  const source =
    '[standard](notes/a.md "A title") [wrapped](<notes/My file (PA).pdf>) [encoded](notes/My%20file%20(PA).pdf) [web](https://example.com/a_(b)) [leading]( notes/a.md) [outer](   notes/a.md  )'
  expect(hrefs(agentMarkdown.parse(source))).toEqual(hrefs(userMarkdown.parse(source)))
  for (const literal of [
    '`[file](notes/My file.pdf)`',
    '```md\n[file](notes/My file.pdf)\n```',
    '\\[file](notes/My file.pdf)',
    '[file](notes/My file (PA).pdf',
    '[file](notes/My file.pdf\nnext line)',
    '[file](../My file.pdf)',
    '[file](javascript:some code.pdf)',
  ])
    expect(hrefs(agentMarkdown.parse(literal))).toEqual([])
  const file = '[file](notes/My file.pdf)'
  expect(hrefs(userMarkdown.parse(file))).toEqual([])
  expect(hrefs(new MarkdownManager({ extensions: [StarterKit] }).parse(file))).toEqual([])
})

it('keeps nested filename parentheses, label formatting, escapes and encoded characters intact', () => {
  const cases = [
    [
      '[**研究文件**](资料/Personal Agent (PA (v2)) 研究.pdf)',
      '资料/Personal Agent (PA (v2)) 研究.pdf',
    ],
    ['[file](资料/My \\(PA\\) file.pdf)', '资料/My (PA) file.pdf'],
    ['[a [b]](资料/Personal　Agent.pdf)', '资料/Personal　Agent.pdf'],
    ['[file](资料/100%25 ready.pdf)', '资料/100% ready.pdf'],
    ['[file](  资料/My file.pdf  )', '资料/My file.pdf'],
  ]
  for (const [source, path] of cases)
    expect(hrefs(agentMarkdown.parse(source)).map(agentFilePath)).toEqual([path])
  expect(hrefs(agentMarkdown.parse('[file](%2e%2e/My file.pdf)'))).toEqual([])
  expect(hrefs(agentMarkdown.parse('[file](/tmp/My file.pdf)'))).toEqual([])
})

it.each([
  '[Doc](notes/a.md "file y.pdf)")',
  "[Doc](notes/a.md 'file y.pdf)')",
  '[Doc](notes/a.md (file y.pdf))',
  '[Doc](<notes/My file (PA).pdf> "file y.pdf)")',
  '![Image](notes/a.png "file y.png)")',
])('leaves valid link destinations and titles to the standard parser: %s', (source) => {
  expect(agentMarkdown.parse(source)).toEqual(userMarkdown.parse(source))
})

it('keeps chat bold tolerance and user line breaks out of the document parser', () => {
  const document = new MarkdownManager({ extensions: [StarterKit] })
  const source = '**中文。**接着写'
  expect(agentMarkdown.parse(source).content?.[0].content?.[0].marks).toEqual([{ type: 'bold' }])
  expect(document.parse(source).content?.[0].content?.[0].text).toBe(source)
  expect(userMarkdown.parse('first\nsecond').content?.[0].content?.[1].type).toBe('hardBreak')
  expect(document.parse('first\nsecond').content?.[0].content).toHaveLength(1)
})
