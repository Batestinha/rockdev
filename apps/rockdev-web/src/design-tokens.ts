/** Shared by Ant Design, the component gallery and contrast qualification. */
export const rockdevPalette = {
  light: {
    canvas:'#f4f6f3', surface:'#ffffff', raised:'#ffffff', muted:'#edf2ed',
    text:'#18382c', secondary:'#53675c', border:'#cbd7ce', controlBorder:'#7b8e80',
    primary:'#146345', primaryText:'#ffffff', selected:'#e1efe6',
    info:'#165d9e', success:'#276c48', warning:'#865000', error:'#b42326', focus:'#1765a1',
  },
  dark: {
    canvas:'#101b17', surface:'#172820', raised:'#1e3229', muted:'#233c30',
    text:'#e4eee8', secondary:'#b4c7bc', border:'#496355', controlBorder:'#7f9588',
    primary:'#83d6aa', primaryText:'#10271b', selected:'#294b38',
    info:'#91c9ff', success:'#83d6aa', warning:'#f4c275', error:'#ff9da2', focus:'#91c9ff',
  },
} as const;

export const rockdevTypography = {
  fontFamily:'"Noto Sans", ui-sans-serif, system-ui, sans-serif',
  fontSize:14, fontSizeHeading1:28, fontSizeHeading2:24, fontSizeHeading3:20,
  fontSizeHeading4:18, fontSizeHeading5:16, lineHeight:1.6,
} as const;
