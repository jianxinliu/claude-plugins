// 本插件用到的 dagre 接口的类型（完整声明见 @dagrejs/dagre 的 dist/dagre.d.ts）。

export type DagrePoint = { x: number; y: number }
export type DagreNodeLabel = { width?: number; height?: number; x?: number; y?: number }
export type DagreEdgeLabel = {
  width?: number
  height?: number
  labelpos?: 'l' | 'c' | 'r'
  minlen?: number
  weight?: number
  x?: number
  y?: number
  points?: DagrePoint[]
}
export type DagreGraphLabel = {
  rankdir?: 'TB' | 'BT' | 'LR' | 'RL'
  nodesep?: number
  ranksep?: number
  edgesep?: number
  marginx?: number
  marginy?: number
  width?: number
  height?: number
}

export interface DagreGraph {
  setGraph(label: DagreGraphLabel): DagreGraph
  graph(): DagreGraphLabel
  setDefaultEdgeLabel(fn: () => DagreEdgeLabel): DagreGraph
  setNode(id: string, label: DagreNodeLabel): DagreGraph
  node(id: string): DagreNodeLabel | undefined
  setParent(id: string, parent: string): DagreGraph
  setEdge(from: string, to: string, label: DagreEdgeLabel, name: string): DagreGraph
  edge(from: string, to: string, name: string): DagreEdgeLabel | undefined
}

declare const dagre: {
  graphlib: { Graph: new (options?: { directed?: boolean; multigraph?: boolean; compound?: boolean }) => DagreGraph }
  layout: (graph: DagreGraph) => void
}
export default dagre
