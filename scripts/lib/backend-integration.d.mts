export function discoverIntegrationFixtures(root:string):Promise<string[]>;
export function discoverUnitFixtures(root:string):Promise<string[]>;
export function selectIntegrationFixtures(fixtures:string[],filter?:string,requireFull?:boolean):string[];
export function verifyIntegrationReport(report:unknown):number;
export function isolatedDatabaseUrl(env?:NodeJS.ProcessEnv):URL;
