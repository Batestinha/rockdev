/** Display colours are shared by the legend and all map renderers. Source
 * attributes and coordinate inspection remain the authoritative detail. */
export const LAND_OVERLAYS={
  classification:{id:'c10f6fd1-bc0b-50a1-97e6-9cfe728ea25f',key:'land.classification',title:'Land classification',minimumZoom:12,
    colors:{'1':'#d95f5f','2':'#dfb84b','3':'#c3d46b','4':'#99b86b','5':'#3d9258','6':'#a6a052','7':'#b1a591','8':'#5fb8a1','9':'#4d9fce',UNKNOWN:'#8b9296'},
    labels:{'1':'Built-up land','2':'Agriculture','3':'Pastures','4':'Agroforestry','5':'Forests','6':'Scrubland','7':'Open or sparsely vegetated land','8':'Wetlands','9':'Surface water',UNKNOWN:'Unknown'}},
  ownership:{id:'7a6e61c5-83e8-572b-8134-c43c6f0f70f2',key:'land.ownership',title:'Land ownership',minimumZoom:10,
    colors:{COMMUNAL:'#3fa787',STATE:'#558bd0',MUNICIPAL:'#b18aeb',OTHER_INSTITUTIONAL:'#d8a746',UNKNOWN:'#8b9296',CONFLICTING:'#e8647a'},
    labels:{COMMUNAL:'Communal',STATE:'State',MUNICIPAL:'Municipal',OTHER_INSTITUTIONAL:'Other institutional',UNKNOWN:'Unknown',CONFLICTING:'Conflicting evidence'}},
} as const;
export const landOverlayDefinition=(key:string)=>Object.values(LAND_OVERLAYS).find(layer=>layer.key===key);
