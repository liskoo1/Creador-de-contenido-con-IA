/** Final API boundary: never persist an unsuccessful video job as a completed post. */
function assertWorkflowResult(result, { contentType, mediaType } = {}) {
  const expectsVideo = ['video', 'audio-reel'].includes(contentType) || mediaType === 'video';
  const video = result?.video;
  if (!result || (expectsVideo && (
    result.success === false || result.mock === true || !video ||
    video.success === false || video.mock === true ||
    typeof video.url !== 'string' || !video.url.trim()
  ))) {
    const error = new Error('La generación no produjo un vídeo final válido. No se ha guardado como completada.');
    error.code = 'VIDEO_RESULT_INVALID';
    throw error;
  }
  return result;
}

module.exports = { assertWorkflowResult };
