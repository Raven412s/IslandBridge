package com.islandbridge.app.model

object EdgeMirror {
    fun tabletSendingEdgeFor(laptopEdge: DeviceEdge): DeviceEdge = when (laptopEdge) {
        DeviceEdge.LEFT -> DeviceEdge.RIGHT
        DeviceEdge.RIGHT -> DeviceEdge.LEFT
        DeviceEdge.TOP -> DeviceEdge.BOTTOM
        DeviceEdge.BOTTOM -> DeviceEdge.TOP
    }

    fun laptopEdgeFor(tabletSendingEdge: DeviceEdge): DeviceEdge = when (tabletSendingEdge) {
        DeviceEdge.LEFT -> DeviceEdge.RIGHT
        DeviceEdge.RIGHT -> DeviceEdge.LEFT
        DeviceEdge.TOP -> DeviceEdge.BOTTOM
        DeviceEdge.BOTTOM -> DeviceEdge.TOP
    }

    fun describeDirection(laptopEdge: DeviceEdge): String {
        val tabletEdge = tabletSendingEdgeFor(laptopEdge)
        return "Laptop ${laptopEdge.displayLabel()} → Drag ${tabletEdge.displayLabel()} edge"
    }

    private fun DeviceEdge.displayLabel(): String =
        wireName.replaceFirstChar { it.uppercaseChar() }
}
