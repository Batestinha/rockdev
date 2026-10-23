import {NavigationController} from '@topomare/rockexplorer/map/navigation-controller';
import {loadFerrostar} from './ferrostar-loader.js';
export * from '@topomare/rockexplorer/map/navigation-controller';
export class RockdevNavigationController extends NavigationController {
  constructor(...args:ConstructorParameters<typeof NavigationController>){super(args[0],args[1],args[2],args[3]??loadFerrostar);}
}
