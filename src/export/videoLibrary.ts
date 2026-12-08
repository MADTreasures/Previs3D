/**
 * Die Teile der Bibliothek Mediabunny, die das Vorschauvideo braucht. Dieses Modul wird erst bei
 * Bedarf nachgeladen (siehe video.ts); weil es nur einzelne Namen weiterreicht, landet auch nur
 * deren Code in der nachgeladenen Datei.
 */
export { BufferTarget, Mp4OutputFormat, Output, Quality, VideoSample, VideoSampleSource, WebMOutputFormat, canEncodeVideo } from 'mediabunny';
