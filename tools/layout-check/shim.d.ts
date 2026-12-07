// Just enough of the Lens API for the pure layout modules to compile under Node.
// tsc may still report Lens-only members of vec3 / quat used by helpers the check never calls; JS is emitted anyway.
declare class vec3 { constructor(x: number, y: number, z: number); x: number; y: number; z: number; }
declare class quat { }
declare function print(s: any): void;
