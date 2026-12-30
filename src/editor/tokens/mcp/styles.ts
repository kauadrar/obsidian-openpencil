// P1-C: Style CRUD MCP tools (list_styles, create_style, rename_style, delete_style, apply_style).
// Reuses FigmaAPI style methods and applyStyle logic from @open-pencil/core 0.19.0.
import type { FigmaAPI } from '@open-pencil/core/figma-api'
import type { SceneGraph, SceneNode, SharedStyleType } from '@open-pencil/scene-graph'
import { isTokenError, tokenError, trimName } from './errors.ts'

export type StyleToolType = 'TEXT' | 'EFFECT' | 'PAINT'

const STYLE_TYPE_TO_SHARED: Record<StyleToolType, SharedStyleType> = {
  TEXT: 'TEXT',
  EFFECT: 'EFFECT',
  PAINT: 'FILL',
}

function getLocalStylesByType(figma: FigmaAPI, type: StyleToolType) {
  if (type === 'TEXT') return figma.getLocalTextStyles()
  if (type === 'EFFECT') return figma.getLocalEffectStyles()
  return figma.getLocalPaintStyles()
}

function styleUsesNode(node: SceneNode, styleId: string): boolean {
  return (
    node.textStyleId === styleId ||
    node.fillStyleId === styleId ||
    node.strokeStyleId === styleId ||
    node.effectStyleId === styleId
  )
}

function countStyleUsers(graph: SceneGraph, styleId: string): SceneNode[] {
  const users: SceneNode[] = []
  for (const page of graph.getPages()) {
    const stack = [...page.childIds]
    while (stack.length > 0) {
      const id = stack.pop()!
      const node = graph.getNode(id)
      if (!node) continue
      if (styleUsesNode(node, styleId)) users.push(node)
      for (let i = node.childIds.length - 1; i >= 0; i--) {
        stack.push(node.childIds[i])
      }
    }
  }
  return users
}

export function execListStyles(figma: FigmaAPI, args: Record<string, unknown>) {
  const filter = args.type ? (String(args.type) as StyleToolType) : undefined
  const types: StyleToolType[] = filter ? [filter] : ['TEXT', 'EFFECT', 'PAINT']
  const styles: { id: string; name: string; type: StyleToolType; description: string }[] = []

  for (const type of types) {
    for (const style of getLocalStylesByType(figma, type)) {
      styles.push({
        id: style.id,
        name: style.name,
        type,
        description: style.description ?? '',
      })
    }
  }

  return { count: styles.length, styles }
}

export function execCreateStyle(graph: SceneGraph, figma: FigmaAPI, args: Record<string, unknown>) {
  const type = String(args.type ?? '') as StyleToolType
  if (type !== 'TEXT' && type !== 'EFFECT' && type !== 'PAINT') {
    return tokenError('INVALID_VALUE', `Unsupported style type "${type}". Expected TEXT, EFFECT, or PAINT`)
  }
  const name = trimName(args.name)
  if (isTokenError(name)) return name

  const fromNodeId = String(args.from_node_id ?? '')
  const sourceNode = graph.getNode(fromNodeId)
  if (!sourceNode) {
    return tokenError('NOT_FOUND', `Source node "${fromNodeId}" not found`)
  }

  const existing = getLocalStylesByType(figma, type)
  if (existing.some((s) => s.name === name)) {
    return tokenError('DUPLICATE_NAME', `${type} style "${name}" already exists`)
  }

  // A style with nothing captured would clear every layer it is applied to. TEXT always has typography to capture.
  if (type === 'PAINT' && sourceNode.fills.length === 0) {
    return tokenError('INVALID_VALUE', `Node "${fromNodeId}" has no fills to capture in a PAINT style`)
  }
  if (type === 'EFFECT' && sourceNode.effects.length === 0) {
    return tokenError('INVALID_VALUE', `Node "${fromNodeId}" has no effects to capture in an EFFECT style`)
  }

  if (type === 'PAINT') {
    const style = figma.createPaintStyle()
    style.name = name
    const styleNode = graph.getSharedStyleNode(style.id, 'FILL')
    if (styleNode) {
      styleNode.fills = structuredClone(sourceNode.fills)
    }
    return { id: style.id, name: style.name, type }
  }

  if (type === 'EFFECT') {
    const style = figma.createEffectStyle()
    style.name = name
    const styleNode = graph.getSharedStyleNode(style.id, 'EFFECT')
    if (styleNode) {
      styleNode.effects = structuredClone(sourceNode.effects)
    }
    return { id: style.id, name: style.name, type }
  }

  if (sourceNode.type !== 'TEXT') {
    return tokenError('TYPE_MISMATCH', `Node "${fromNodeId}" is ${sourceNode.type}, expected TEXT for a TEXT style`)
  }
  const style = figma.createTextStyle()
  style.name = name
  const styleNode = graph.getSharedStyleNode(style.id, 'TEXT')
  if (styleNode) {
    styleNode.fontFamily = sourceNode.fontFamily
    styleNode.fontWeight = sourceNode.fontWeight
    styleNode.italic = sourceNode.italic
    styleNode.fontSize = sourceNode.fontSize
    styleNode.lineHeight = structuredClone(sourceNode.lineHeight)
    styleNode.letterSpacing = structuredClone(sourceNode.letterSpacing)
    styleNode.textDecoration = sourceNode.textDecoration
    styleNode.textCase = sourceNode.textCase
  }
  return { id: style.id, name: style.name, type }
}

export function execRenameStyle(figma: FigmaAPI, args: Record<string, unknown>) {
  const id = String(args.id ?? '')
  const style = figma.getStyleById(id)
  if (!style) return tokenError('NOT_FOUND', `Style "${id}" not found`)

  const name = trimName(args.name)
  if (isTokenError(name)) return name
  if (style.name === name) return { id, name, changed: false }

  const styleType = style.type as StyleToolType
  const siblings = getLocalStylesByType(figma, styleType)
  if (siblings.some((s) => s.id !== id && s.name === name)) {
    return tokenError('DUPLICATE_NAME', `${styleType} style "${name}" already exists`)
  }

  style.name = name
  return { id, name }
}

export function execDeleteStyle(graph: SceneGraph, figma: FigmaAPI, args: Record<string, unknown>) {
  const id = String(args.id ?? '')
  const style = figma.getStyleById(id)
  if (!style) return tokenError('NOT_FOUND', `Style "${id}" not found`)

  const users = countStyleUsers(graph, id)
  if (args.dry_run === true) {
    return { deleted: id, affected_nodes: users.length, applied: false }
  }

  for (const node of users) {
    graph.updateNode(node.id, {
      ...(node.textStyleId === id ? { textStyleId: '' } : {}),
      ...(node.fillStyleId === id ? { fillStyleId: '' } : {}),
      ...(node.strokeStyleId === id ? { strokeStyleId: '' } : {}),
      ...(node.effectStyleId === id ? { effectStyleId: '' } : {}),
    })
  }
  style.remove()
  return { deleted: id, affected_nodes: users.length, applied: true }
}

export function execApplyStyle(graph: SceneGraph, figma: FigmaAPI, args: Record<string, unknown>) {
  const ids = Array.isArray(args.ids) ? args.ids.map(String) : []
  const styleId = typeof args.style_id === 'string' ? args.style_id : ''
  const type = String(args.type ?? '') as StyleToolType

  if (type !== 'TEXT' && type !== 'EFFECT' && type !== 'PAINT') {
    return tokenError('INVALID_VALUE', `Unsupported style type "${type}". Expected TEXT, EFFECT, or PAINT`)
  }
  if (ids.length === 0) {
    return tokenError('INVALID_VALUE', 'ids must be a non-empty array of node IDs')
  }

  // Validate all nodes and the style before applying to any node.
  const missing = ids.filter((id) => !figma.getNodeById(id))
  if (missing.length > 0) {
    return tokenError('NOT_FOUND', `Nodes not found: ${missing.join(', ')}`)
  }

  if (styleId !== '') {
    const sharedType = STYLE_TYPE_TO_SHARED[type]
    const styleNode = graph.getSharedStyleNode(styleId, sharedType)
    if (!styleNode) {
      return tokenError('NOT_FOUND', `${type} style "${styleId}" not found`)
    }
    if ((type === 'PAINT' && styleNode.fills.length === 0) || (type === 'EFFECT' && styleNode.effects.length === 0)) {
      return { ids, style_id: styleId, type, applied: false, skipped: ids.map((id) => ({ id, reason: 'EMPTY_STYLE' })) }
    }
  }

  for (const id of ids) {
    const node = figma.getNodeById(id) as unknown as Record<string, unknown> | null
    if (!node) continue
    if (type === 'PAINT') node.fillStyleId = styleId
    else if (type === 'EFFECT') node.effectStyleId = styleId
    else if (type === 'TEXT') node.textStyleId = styleId
  }

  return { ids, style_id: styleId, type, applied: true }
}
