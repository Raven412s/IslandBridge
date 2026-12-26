export const IPC_CHANNELS = {
  // Window & Hit-testing
  windowSetInteractiveRects: 'window:set-interactive-rects',
  windowSetFocusable: 'window:set-focusable',
  windowSetFullscreenHide: 'window:set-fullscreen-hide',
  windowGetDisplayInfo: 'window:get-display-info',
  windowMoveBy: 'window:move-by',
  windowResetPosition: 'window:reset-position',

  // Transfers & Drops
  transfersList: 'transfers:list',
  transfersPickDestinationFolder: 'transfers:pick-destination-folder',
  transfersAccept: 'transfers:accept',
  transfersCancel: 'transfers:cancel',
  transfersPause: 'transfers:pause',
  transfersResume: 'transfers:resume',
  transfersOpenInExplorer: 'transfers:open-in-explorer',
  transfersStartDragOut: 'transfers:start-drag-out',
  transfersDismiss: 'transfers:dismiss',
  transfersGetFreeSpace: 'transfers:get-free-space',
  transfersListFavoriteFolders: 'transfers:list-favorite-folders',
  transfersSetFavoriteFolders: 'transfers:set-favorite-folders',
  transfersEvent: 'transfers:event',

  // Devices, Network & Pairing
  devicesGetPairingInfo: 'devices:get-pairing-info',
  devicesList: 'devices:list',
  devicesUpdateEdge: 'devices:update-edge',
  devicesUnpair: 'devices:unpair',
  devicesRotatePin: 'devices:rotate-pin',
  devicesGetNetworkDiagnostics: 'devices:get-network-diagnostics',
  devicesEvent: 'devices:event',

  // Media
  mediaGetState: 'media:get-state',
  mediaCommand: 'media:command',
  mediaState: 'media:state',

  // Notes
  notesList: 'notes:list',
  notesGet: 'notes:get',
  notesCreate: 'notes:create',
  notesUpdate: 'notes:update',
  notesDelete: 'notes:delete',
  notesRestore: 'notes:restore',
  notesEmptyTrash: 'notes:empty-trash',
  notesSaveAttachment: 'notes:save-attachment',
  notesReadAttachmentDataUrl: 'notes:read-attachment-data-url',
  notesGetConfig: 'notes:get-config',
  notesChooseExternalFolder: 'notes:choose-external-folder',
  notesOpenFolder: 'notes:open-folder',
  notesEvent: 'notes:event',
} as const;
