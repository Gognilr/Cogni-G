'use strict';

function installOutboundPreviewFixture(approval, decide = request => request.can_send ? request.request_sha256 : null) {
  const previews = [];
  approval.setOutboundPreviewWindowProvider(() => ({
    isDestroyed: () => false,
    isMinimized: () => false,
    show() {},
    focus() {},
    webContents: {
      isDestroyed: () => false,
      send(channel, request) {
        if (channel !== 'model:outboundPreviewRequired') return;
        previews.push(request);
        approval.resolveOutboundPreviewApproval(request.preview_id, request.task_id, decide(request));
      },
    },
  }));
  return previews;
}

module.exports = { installOutboundPreviewFixture };
