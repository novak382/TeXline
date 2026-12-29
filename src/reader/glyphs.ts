import {renderMonoSvg} from '../ui/icons';
const svg=(path:string)=>renderMonoSvg('<path d="'+path+'"/>');
export const glyph = {
  thumbs:svg('M2 2h5v5H2zM9 2h5v5H9zM2 9h5v5H2zM9 9h5v5H9z'),
  print:svg('M4 6V2h8v4M4 12H2V6.5q0-.9 1-.9h10q1 0 1 .9V12h-2M4 9.6h8v4.6H4zM11.7 7.6h.4'),
  annotate:svg('M2 11.2 11.1 2a.9.9 0 0 1 1.3 0L14 3.6a.9.9 0 0 1 0 1.3L4.8 14l-3.4.6zM9.7 3.5l2.8 2.8M8.5 14H14'),
  region:svg('M5.7 2H2v3.7M10.3 2H14v3.7M14 10.3V14h-3.7M5.7 14H2v-3.7M5.3 8h5.4M8 5.3v5.4'),
  split:svg('M2 3h12v10H2zM8 3v10M4 6h2M10 10h2'),
  rotate:svg('M8 1.5h3a3.4 3.4 0 0 1 3.4 3.4v2.4m-2.1-2.1 2.1 2.1 1.4-2.4M2 5h8v9H2z'),
  layout:svg('M1.5 2.8h5.4v10.4H1.5zM9.1 2.8h5.4v10.4H9.1z'),
  results:svg('M2 3h1m2.5 0H14M2 8h1m2.5 0H14M2 13h1m2.5 0H14'),
  save:svg('M8 1.7v8.6M4.6 7.3l3.4 3.4 3.4-3.4M2 10.4v2.4c0 .7.6 1.2 1.2 1.2h9.6c.6 0 1.2-.5 1.2-1.2v-2.4'),
  organize:svg('M2 2h8v10H2zM5 14h8V5M4.4 5h3M4.4 7.5h2'),
  comment:svg('M3.1 2.2H13q1.4 0 1.4 1.6v6q0 1.6-1.4 1.6H7L3.2 14v-2.6Q1.6 11.4 1.6 10V3.8q0-1.6 1.5-1.6M5 5.6h6M5 8.3h3.4'),
};
