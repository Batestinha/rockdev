import {theme,type ThemeConfig} from 'antd';
import type {WorkspaceTheme} from './workspace-preferences.js';
import {rockdevPalette,rockdevTypography} from './design-tokens.js';

/** Production and browser fixtures share the same readable theme tokens. */
export function applicationTheme(mode:WorkspaceTheme):ThemeConfig{
  const palette=rockdevPalette[mode];
  return {
    algorithm:mode==='dark'?theme.darkAlgorithm:theme.defaultAlgorithm,
    token:{...rockdevTypography,borderRadius:8,controlHeight:36,controlHeightSM:30,
      colorPrimary:palette.primary,colorInfo:palette.info,colorSuccess:palette.success,
      colorWarning:palette.warning,colorError:palette.error,colorText:palette.text,
      colorTextSecondary:palette.secondary,colorTextDescription:palette.secondary,
      colorTextPlaceholder:palette.secondary,colorTextTertiary:palette.secondary,colorTextQuaternary:palette.secondary,
      colorTextLightSolid:palette.primaryText,colorLink:palette.info,
      colorBgLayout:palette.canvas,colorBgContainer:palette.surface,colorBgElevated:palette.raised,
      colorBorder:palette.controlBorder,colorBorderSecondary:palette.border,
      colorPrimaryBg:palette.selected,colorFillAlter:palette.muted},
    components:{
      Button:{primaryColor:palette.primaryText,fontWeight:600,primaryShadow:'none',defaultShadow:'none',dangerColor:palette.primaryText},
      Card:{headerFontSize:15,headerFontSizeSM:15,bodyPadding:20,bodyPaddingSM:16,headerHeightSM:48},
      Table:{headerBg:palette.muted,headerColor:palette.secondary,rowHoverBg:palette.selected,cellPaddingBlock:12},
      Segmented:{trackBg:palette.muted,itemSelectedBg:palette.surface,itemSelectedColor:palette.text},
      Modal:{titleFontSize:20},Badge:{colorTextLightSolid:palette.primaryText},
    },
  };
}
