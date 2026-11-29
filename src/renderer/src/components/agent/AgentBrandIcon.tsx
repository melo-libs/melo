import type { AgentApiServiceId } from '@shared/agentApi'
import type { AgentProvider } from '@shared/types/agent'
import anthropic from '../../assets/ai-brands/anthropic.svg'
import claudeCode from '../../assets/ai-brands/claudecode-color.svg'
import codex from '../../assets/ai-brands/codex.svg'
import deepseek from '../../assets/ai-brands/deepseek-color.svg'
import kimi from '../../assets/ai-brands/kimi.svg'
import openai from '../../assets/ai-brands/openai.svg'
import zhipu from '../../assets/ai-brands/zhipu-color.svg'
import { Icon } from '../Icon'
import './agent-brand-icon.scss'

const marks = {
  anthropic: { source: anthropic, mono: true },
  'claude-code': { source: claudeCode, mono: false },
  codex: { source: codex, mono: true },
  deepseek: { source: deepseek, mono: false },
  kimi: { source: kimi, mono: true },
  openai: { source: openai, mono: true },
  zhipu: { source: zhipu, mono: false },
} as const

type AgentBrand = keyof typeof marks | 'custom'
const serviceBrands: Record<AgentApiServiceId, AgentBrand> = {
  anthropic: 'anthropic',
  deepseek: 'deepseek',
  zhipu: 'zhipu',
  'zhipu-coding': 'zhipu',
  kimi: 'kimi',
  'kimi-coding': 'kimi',
  openai: 'openai',
  custom: 'custom',
}
export const agentServiceBrand = (service: AgentApiServiceId): AgentBrand => serviceBrands[service]
export const agentHarnessBrand = (provider: AgentProvider): AgentBrand =>
  provider === 'claude' ? 'claude-code' : 'codex'

export function AgentBrandIcon({ brand, size = 16 }: { brand: AgentBrand; size?: number }) {
  if (brand === 'custom') return <Icon name="globe" size={size} />
  const mark = marks[brand]
  // Monochrome marks inherit the control's color in both themes.
  return mark.mono ? (
    <span
      className="agent-brand-icon agent-brand-icon-mono"
      data-brand={brand}
      aria-hidden="true"
      style={{ width: size, height: size, maskImage: `url("${mark.source}")` }}
    />
  ) : (
    <img
      className="agent-brand-icon"
      data-brand={brand}
      src={mark.source}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  )
}
