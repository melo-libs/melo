import { useEffect, useState } from 'react'

// 3×3 dot grid from Beautiful UI's Loading State; the delays sweep the dots as a chevron.
const DELAYS = [0, 80, 160, 80, 160, 240, 160, 240, 320]

export function AgentLoader() {
  return (
    <span className="agent-loader" aria-hidden>
      {DELAYS.map((delay, index) => (
        <span key={index} style={{ animationDelay: `${delay}ms` }} />
      ))}
    </span>
  )
}

export function AgentElapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - since) / 1000))
  return (
    <span className="agent-elapsed">
      {seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}
    </span>
  )
}
