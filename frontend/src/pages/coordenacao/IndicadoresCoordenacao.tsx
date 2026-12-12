/**
 * IndicadoresCoordenacao — o curso ao longo do tempo.
 *
 * O painel da coordenação mostra onde está o problema agora, disciplina por
 * disciplina. Esta página responde à pergunta seguinte: está melhorando?
 * Por isso cada número vem comparado com o período anterior de mesmo
 * tamanho, e as séries são semanais.
 *
 * Os gráficos são SVG desenhados à mão, sem biblioteca: são poucos, simples,
 * e assim herdam as variáveis de tema (claro e escuro) como o resto da
 * interface. Cada gráfico também pode ser lido como tabela.
 */

import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'

import api from '../../services/api'

/* ============================================================
   Tipos da resposta de /forum/indicadores-coordenacao/
   ============================================================ */
interface Resumo {
  duvidas: number
  respondidas: number
  com_melhor_resposta: number
  taxa_resposta: number | null
  taxa_resposta_24h: number | null
  mediana_horas_primeira_resposta: number | null
  alunos_perguntando: number
}

interface Etapa { etapa: string; total: number }

interface Indicadores {
  periodo: { inicio: string; fim: string; semanas: number }
  resumo: Resumo & { anterior: Resumo }
  funil: Etapa[]
  semanal: {
    semana: string
    duvidas: number
    respondidas: number
    mediana_horas_primeira_resposta: number | null
  }[]
  quem_responde: { papel: string; rotulo: string; total: number }[]
  voluntariado: { funil: Etapa[]; horas_certificadas: number; estudantes: number }
}

/* ============================================================
   Formatação
   ============================================================ */
const AZUL = 'var(--accent-blue)'
const pct = (v: number | null) =>
  v === null ? '—' : `${(v * 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%`
const num = (v: number) => v.toLocaleString('pt-BR')

function espera(horas: number | null): string {
  if (horas === null) return '—'
  if (horas < 1) return `${Math.round(horas * 60)} min`
  if (horas < 48) return `${horas.toLocaleString('pt-BR', { maximumFractionDigits: 1 })} h`
  return `${Math.round(horas / 24)} dias`
}

function diaMes(iso: string): string {
  const [, m, d] = iso.split('-')
  return `${d}/${m}`
}

/* Escala com teto redondo e quatro divisões. */
function escala(max: number) {
  if (max <= 0) return { teto: 4, passo: 1 }
  const bruto = max / 4
  const mag = 10 ** Math.floor(Math.log10(bruto))
  const passo = [1, 2, 2.5, 5, 10].map(m => m * mag).find(p => p >= bruto) ?? bruto
  return { teto: passo * Math.ceil(max / passo), passo }
}

/* Largura do contêiner, para os SVGs ocuparem o espaço disponível. */
function useLargura<T extends HTMLElement>() {
  const [el, setEl] = useState<T | null>(null)
  const [largura, setLargura] = useState(600)
  useEffect(() => {
    if (!el) return
    const obs = new ResizeObserver(([e]) => setLargura(Math.floor(e.contentRect.width)))
    obs.observe(el)
    return () => obs.disconnect()
  }, [el])
  return [setEl, largura] as const
}

/* ============================================================
   Peças
   ============================================================ */

/** Indicador com variação. melhorSobe diz se subir é bom. */
function Kpi({ rotulo, valor, atual, anterior, melhorSobe, pontos, comparavel }: {
  rotulo: string
  valor: string
  atual: number | null
  anterior: number | null
  melhorSobe: boolean
  pontos?: boolean
  comparavel: boolean
}) {
  let delta: { texto: string; cor: string; seta: string } | null = null
  if (comparavel && atual !== null && anterior !== null && (pontos || anterior !== 0)) {
    const bruto = pontos ? (atual - anterior) * 100 : (atual - anterior) / anterior
    if (Math.abs(bruto) >= (pontos ? 0.5 : 0.005)) {
      const sobe = bruto > 0
      const bom = sobe === melhorSobe
      const texto = pontos
        ? `${Math.abs(bruto).toLocaleString('pt-BR', { maximumFractionDigits: 0 })} p.p.`
        : `${(Math.abs(bruto) * 100).toLocaleString('pt-BR', { maximumFractionDigits: 0 })}%`
      delta = { texto, seta: sobe ? '▲' : '▼', cor: bom ? 'var(--delta-bom)' : 'var(--accent-red)' }
    } else {
      delta = { texto: 'estável', seta: '–', cor: 'var(--text-tertiary)' }
    }
  }

  return (
    <div style={{ padding: '16px 18px', background: 'var(--bg-card)', border: '1px solid var(--border)', borderRadius: '12px' }}>
      <div style={{ fontSize: '12px', color: 'var(--text-tertiary)' }}>{rotulo}</div>
      <div className="font-semibold" style={{ fontSize: '24px', color: 'var(--text-primary)', margin: '4px 0 2px', whiteSpace: 'nowrap' }}>
        {valor}
      </div>
      <div style={{ fontSize: '12px', fontWeight: 500, color: delta?.cor ?? 'var(--text-tertiary)', minHeight: '16px' }}>
        {delta && <><span aria-hidden="true">{delta.seta}</span> {delta.texto}</>}
      </div>
    </div>
  )
}

function Cartao({ titulo, subtitulo, tabela, children, largo }: {
  titulo: string
  subtitulo?: ReactNode
  tabela: { colunas: string[]; linhas: (string | number)[][] }
  children: ReactNode
  largo?: boolean
}) {
  const [verTabela, setVerTabela] = useState(false)
  return (
    <section
      style={{
        gridColumn: largo ? '1 / -1' : undefined,
        background: 'var(--bg-card)', border: '1px solid var(--border)',
        borderRadius: '12px', padding: '18px 20px', minWidth: 0,
      }}
    >
      <div className="flex items-start justify-between" style={{ gap: '12px', marginBottom: '14px' }}>
        <div>
          <h2 className="font-semibold" style={{ fontSize: '15px', color: 'var(--text-primary)' }}>{titulo}</h2>
          {subtitulo && (
            <p style={{ fontSize: '12.5px', color: 'var(--text-secondary)', marginTop: '2px' }}>{subtitulo}</p>
          )}
        </div>
        <button
          type="button"
          onClick={() => setVerTabela(v => !v)}
          aria-pressed={verTabela}
          className="rounded-md cursor-pointer flex-shrink-0"
          style={{
            padding: '4px 10px', fontSize: '12px', color: 'var(--text-secondary)',
            background: 'transparent', border: '1px solid var(--border)',
          }}
        >
          {verTabela ? 'Ver gráfico' : 'Ver tabela'}
        </button>
      </div>

      {verTabela ? (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13px' }}>
            <thead>
              <tr>
                {tabela.colunas.map((c, i) => (
                  <th key={c} style={{
                    textAlign: i ? 'right' : 'left', padding: '6px 8px', fontWeight: 600,
                    color: 'var(--text-tertiary)', borderBottom: '1px solid var(--border)',
                  }}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tabela.linhas.map((l, i) => (
                <tr key={i}>
                  {l.map((v, j) => (
                    <td key={j} style={{
                      textAlign: j ? 'right' : 'left', padding: '6px 8px',
                      fontVariantNumeric: 'tabular-nums', color: 'var(--text-primary)',
                      borderBottom: '1px solid var(--border)',
                    }}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : children}
    </section>
  )
}

/** Barras horizontais: funis e distribuições. */
function Barras({ itens, max, opacidades }: {
  itens: { rotulo: string; valor: number; texto: string; nota?: string; dica: string }[]
  max?: number
  opacidades?: number[]
}) {
  const [ref, largura] = useLargura<HTMLDivElement>()
  const rotuloW = largura < 420 ? 120 : 170
  const area = Math.max(40, largura - rotuloW - 70)
  const teto = max ?? Math.max(1, ...itens.map(i => i.valor))
  const linha = itens.some(i => i.nota) ? 46 : 34

  return (
    <div ref={ref}>
      <svg width={largura} height={itens.length * linha} role="img"
        aria-label={itens.map(i => `${i.rotulo}: ${i.texto}`).join('; ')}>
        {itens.map((it, i) => {
          const y = i * linha + 6
          const w = it.valor > 0 ? Math.max(2, (it.valor / teto) * area) : 0
          const r = Math.min(4, w)
          return (
            <g key={it.rotulo}>
              <title>{it.dica}</title>
              <text x={rotuloW - 10} y={y + 14} textAnchor="end" fontSize="13" fill="var(--text-primary)">{it.rotulo}</text>
              <line x1={rotuloW} x2={rotuloW} y1={y - 3} y2={y + 23} stroke="var(--border)" />
              {w > 0 && (
                <path
                  d={`M${rotuloW},${y}H${rotuloW + w - r}Q${rotuloW + w},${y} ${rotuloW + w},${y + r}V${y + 20 - r}Q${rotuloW + w},${y + 20} ${rotuloW + w - r},${y + 20}H${rotuloW}Z`}
                  fill={AZUL}
                  opacity={opacidades?.[i] ?? 1}
                />
              )}
              <text x={rotuloW + w + 8} y={y + 14} fontSize="13" fontWeight="600" fill="var(--text-primary)">{it.texto}</text>
              {it.nota && (
                <text x={largura < 420 ? 0 : rotuloW + 2} y={y + 36} fontSize="12" fill="var(--text-tertiary)">{it.nota}</text>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/** Colunas empilhadas por semana: respondidas e sem resposta somam as dúvidas da semana. */
function ColunasSemanais({ semanas }: { semanas: Indicadores['semanal'] }) {
  const [ref, largura] = useLargura<HTMLDivElement>()
  const altura = 220
  const m = { t: 10, r: 8, b: 26, l: 32 }
  const iw = largura - m.l - m.r
  const ih = altura - m.t - m.b
  const { teto, passo } = escala(Math.max(...semanas.map(s => s.duvidas), 1))
  const banda = iw / semanas.length
  const larg = Math.max(4, Math.min(24, banda - 6))
  const y = (v: number) => m.t + ih - (v / teto) * ih
  const cada = Math.max(1, Math.ceil(semanas.length / (largura < 500 ? 4 : 7)))

  const ticks: number[] = []
  for (let v = 0; v <= teto + 1e-9; v += passo) ticks.push(v)

  return (
    <div ref={ref}>
      <svg width={largura} height={altura} role="img" aria-label="Dúvidas por semana, respondidas e sem resposta">
        {ticks.map(v => (
          <g key={v}>
            <line x1={m.l} x2={largura - m.r} y1={y(v)} y2={y(v)} stroke="var(--border)" />
            <text x={m.l - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--text-tertiary)">{Math.round(v)}</text>
          </g>
        ))}
        {semanas.map((s, i) => {
          const x = m.l + banda * i + (banda - larg) / 2
          const semResposta = s.duvidas - s.respondidas
          const hResp = y(0) - y(s.respondidas)
          const hSem = y(0) - y(semResposta)
          return (
            <g key={s.semana}>
              <title>{`Semana de ${diaMes(s.semana)}: ${s.duvidas} dúvidas, ${s.respondidas} respondidas, ${semResposta} sem resposta`}</title>
              <rect x={m.l + banda * i} y={m.t} width={banda} height={ih} fill="transparent" />
              {s.respondidas > 0 && (
                <rect x={x} y={y(s.respondidas)} width={larg} height={hResp} fill={AZUL} rx={semResposta ? 0 : 2} />
              )}
              {semResposta > 0 && (
                /* 2px de fundo separam os dois segmentos da pilha. */
                <rect x={x} y={y(s.duvidas)} width={larg} height={Math.max(0, hSem - 2)} fill={AZUL} opacity={0.35} rx={2} />
              )}
              {(semanas.length - 1 - i) % cada === 0 && (
                <text x={x + larg / 2} y={altura - 8} textAnchor="middle" fontSize="11" fill="var(--text-tertiary)">{diaMes(s.semana)}</text>
              )}
            </g>
          )
        })}
      </svg>
    </div>
  )
}

/** Linha da mediana semanal de espera; semanas sem resposta ficam sem ponto. */
function LinhaEspera({ semanas }: { semanas: Indicadores['semanal'] }) {
  const [ref, largura] = useLargura<HTMLDivElement>()
  const altura = 200
  const m = { t: 12, r: 48, b: 26, l: 40 }
  const iw = largura - m.l - m.r
  const ih = altura - m.t - m.b
  const valores = semanas.map(s => s.mediana_horas_primeira_resposta)
  const { teto, passo } = escala(Math.max(1, ...valores.map(v => v ?? 0)))
  const banda = iw / semanas.length
  const x = (i: number) => m.l + banda * i + banda / 2
  const y = (v: number) => m.t + ih - (v / teto) * ih
  const cada = Math.max(1, Math.ceil(semanas.length / (largura < 500 ? 4 : 7)))

  /* Segmentos contínuos só entre semanas que têm valor: ligar por cima de
     uma semana vazia inventaria uma tendência que não foi medida. */
  let d = ''
  valores.forEach((v, i) => {
    if (v === null) return
    d += `${i && valores[i - 1] !== null ? 'L' : 'M'}${x(i)},${y(v)}`
  })
  const ultimo = valores.map((v, i) => [i, v] as const).filter(([, v]) => v !== null).at(-1)

  const ticks: number[] = []
  for (let v = 0; v <= teto + 1e-9; v += passo) ticks.push(v)

  return (
    <div ref={ref}>
      <svg width={largura} height={altura} role="img" aria-label="Mediana semanal do tempo até a primeira resposta, em horas">
        {ticks.map(v => (
          <g key={v}>
            <line x1={m.l} x2={largura - m.r} y1={y(v)} y2={y(v)} stroke="var(--border)" />
            <text x={m.l - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--text-tertiary)">{Math.round(v)} h</text>
          </g>
        ))}
        <path d={d} fill="none" stroke={AZUL} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {valores.map((v, i) => v !== null && (
          <g key={i}>
            <title>{`Semana de ${diaMes(semanas[i].semana)}: mediana de ${espera(v)}`}</title>
            <circle cx={x(i)} cy={y(v)} r={4} fill={AZUL} stroke="var(--bg-card)" strokeWidth={2} />
            <circle cx={x(i)} cy={y(v)} r={12} fill="transparent" />
          </g>
        ))}
        {ultimo && (
          <text x={x(ultimo[0]) + 10} y={y(ultimo[1]!) + 4} fontSize="12" fontWeight="600" fill="var(--text-primary)">
            {espera(ultimo[1])}
          </text>
        )}
        {semanas.map((s, i) => (semanas.length - 1 - i) % cada === 0 && (
          <text key={s.semana} x={x(i)} y={altura - 8} textAnchor="middle" fontSize="11" fill="var(--text-tertiary)">{diaMes(s.semana)}</text>
        ))}
      </svg>
    </div>
  )
}

/* ============================================================
   Página
   ============================================================ */
export default function IndicadoresCoordenacao() {
  const navigate = useNavigate()
  const [semanas, setSemanas] = useState(12)
  const [dados, setDados] = useState<Indicadores | null>(null)
  const [erro, setErro] = useState(false)

  useEffect(() => {
    let ativo = true
    api.get('/forum/indicadores-coordenacao/', { params: { semanas } })
      .then(res => { if (ativo) setDados(res.data) })
      .catch(() => { if (ativo) setErro(true) })
    return () => { ativo = false }
  }, [semanas])

  const r = dados?.resumo
  /* Com poucas dúvidas no período anterior a variação engana (1 → 3 = +200%). */
  const comparavel = (r?.anterior.duvidas ?? 0) >= 10

  return (
    <div>
      <div className="flex items-end justify-between flex-wrap" style={{ gap: '16px', marginBottom: '20px' }}>
        <div>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="cursor-pointer"
            style={{ fontSize: '12.5px', color: 'var(--text-secondary)', background: 'none', border: 0, padding: 0, marginBottom: '6px' }}
          >
            ← Coordenação do curso
          </button>
          <h1 className="font-bold tracking-tight" style={{ fontSize: '23px', color: 'var(--text-primary)', marginBottom: '5px' }}>
            Indicadores do curso
          </h1>
          <p style={{ fontSize: '13.5px', color: 'var(--text-secondary)' }}>
            Como o fórum e o voluntariado evoluem semana a semana.
            {dados && ` De ${diaMes(dados.periodo.inicio)} a ${diaMes(dados.periodo.fim)}.`}
          </p>
        </div>
        <label style={{ fontSize: '12px', color: 'var(--text-tertiary)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
          Período
          <select
            value={semanas}
            onChange={e => { setErro(false); setSemanas(Number(e.target.value)) }}
            className="cursor-pointer outline-none"
            style={{
              padding: '8px 12px', fontSize: '13px', borderRadius: '8px',
              background: 'var(--bg-card)', color: 'var(--text-primary)', border: '1px solid var(--border)',
            }}
          >
            <option value={4}>Últimas 4 semanas</option>
            <option value={8}>Últimas 8 semanas</option>
            <option value={12}>Últimas 12 semanas</option>
            <option value={26}>Últimas 26 semanas</option>
          </select>
        </label>
      </div>

      {erro && (
        <p style={{ padding: '16px', fontSize: '13.5px', color: 'var(--text-secondary)' }}>
          Não foi possível carregar os indicadores.
        </p>
      )}
      {!dados && !erro && (
        <p style={{ padding: '16px', fontSize: '13.5px', color: 'var(--text-secondary)' }}>Carregando indicadores...</p>
      )}

      {dados && r && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px' }}>
            <Kpi rotulo="Dúvidas publicadas" valor={num(r.duvidas)} atual={r.duvidas}
              anterior={r.anterior.duvidas} melhorSobe comparavel={comparavel} />
            <Kpi rotulo="Receberam resposta" valor={pct(r.taxa_resposta)} atual={r.taxa_resposta}
              anterior={r.anterior.taxa_resposta} melhorSobe pontos comparavel={comparavel} />
            <Kpi rotulo="Respondidas em até 24 h" valor={pct(r.taxa_resposta_24h)} atual={r.taxa_resposta_24h}
              anterior={r.anterior.taxa_resposta_24h} melhorSobe pontos comparavel={comparavel} />
            <Kpi rotulo="Espera até a 1ª resposta (mediana)" valor={espera(r.mediana_horas_primeira_resposta)}
              atual={r.mediana_horas_primeira_resposta} anterior={r.anterior.mediana_horas_primeira_resposta}
              melhorSobe={false} comparavel={comparavel} />
            <Kpi rotulo="Alunos que perguntaram" valor={num(r.alunos_perguntando)} atual={r.alunos_perguntando}
              anterior={r.anterior.alunos_perguntando} melhorSobe comparavel={comparavel} />
          </div>
          <p style={{ fontSize: '12px', color: 'var(--text-tertiary)', margin: '8px 0 16px' }}>
            {comparavel
              ? `Variações em relação às ${dados.periodo.semanas} semanas anteriores. Verde indica melhora; vermelho, piora.`
              : `Sem comparação: menos de 10 dúvidas nas ${dados.periodo.semanas} semanas anteriores.`}
          </p>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))', gap: '16px' }}>
            <Cartao
              titulo="Caminho da dúvida"
              subtitulo="Quantas dúvidas foram respondidas e quantas tiveram a melhor resposta marcada"
              tabela={{
                colunas: ['Etapa', 'Dúvidas', '% do total'],
                linhas: dados.funil.map(e => [e.etapa, e.total, pct(r.duvidas ? e.total / r.duvidas : null)]),
              }}
            >
              <Barras
                max={r.duvidas}
                opacidades={[0.45, 0.7, 1]}
                itens={dados.funil.map((e, i) => {
                  const anterior = i ? dados.funil[i - 1].total : null
                  return {
                    rotulo: e.etapa, valor: e.total, texto: num(e.total),
                    nota: i ? `${pct(anterior ? e.total / anterior : null)} da etapa anterior` : undefined,
                    dica: `${e.etapa}: ${num(e.total)}`,
                  }
                })}
              />
            </Cartao>

            <Cartao
              titulo="Quem dá a primeira resposta"
              subtitulo="Se quase tudo depende do professor, a monitoria não está funcionando"
              tabela={{
                colunas: ['Papel', 'Primeiras respostas', '% das respondidas'],
                linhas: dados.quem_responde.map(p => [p.rotulo, p.total, pct(r.respondidas ? p.total / r.respondidas : null)]),
              }}
            >
              <Barras
                itens={dados.quem_responde.map(p => ({
                  rotulo: p.rotulo, valor: p.total,
                  texto: pct(r.respondidas ? p.total / r.respondidas : null),
                  dica: `${p.rotulo}: ${num(p.total)} primeiras respostas`,
                }))}
              />
            </Cartao>

            <Cartao
              largo
              titulo="Dúvidas por semana"
              subtitulo={
                <span className="flex items-center flex-wrap" style={{ gap: '14px' }}>
                  <span className="flex items-center" style={{ gap: '6px' }}>
                    <span style={{ width: '10px', height: '10px', borderRadius: '2px', background: AZUL }} />Respondidas
                  </span>
                  <span className="flex items-center" style={{ gap: '6px' }}>
                    <span style={{ width: '10px', height: '10px', borderRadius: '2px', background: AZUL, opacity: 0.35 }} />Sem resposta
                  </span>
                </span>
              }
              tabela={{
                colunas: ['Semana de', 'Dúvidas', 'Respondidas', 'Sem resposta'],
                linhas: [...dados.semanal].reverse().map(s => [diaMes(s.semana), s.duvidas, s.respondidas, s.duvidas - s.respondidas]),
              }}
            >
              <ColunasSemanais semanas={dados.semanal} />
            </Cartao>

            <Cartao
              largo
              titulo="Espera até a primeira resposta"
              subtitulo="Mediana por semana de publicação. A mediana não é distorcida pela dúvida que ficou esquecida por dias."
              tabela={{
                colunas: ['Semana de', 'Mediana'],
                linhas: [...dados.semanal].reverse().map(s => [diaMes(s.semana), espera(s.mediana_horas_primeira_resposta)]),
              }}
            >
              <LinhaEspera semanas={dados.semanal} />
            </Cartao>

            <Cartao
              largo
              titulo="Voluntariado dos estudantes do curso"
              subtitulo={`${num(dados.voluntariado.estudantes)} estudantes se inscreveram no período · ${num(dados.voluntariado.horas_certificadas)} horas certificadas`}
              tabela={{
                colunas: ['Etapa', 'Inscrições'],
                linhas: dados.voluntariado.funil.map(e => [e.etapa, e.total]),
              }}
            >
              <Barras
                opacidades={[0.4, 0.6, 0.8, 1]}
                itens={dados.voluntariado.funil.map(e => ({
                  rotulo: e.etapa, valor: e.total, texto: num(e.total), dica: `${e.etapa}: ${num(e.total)}`,
                }))}
              />
            </Cartao>
          </div>
        </>
      )}
    </div>
  )
}
