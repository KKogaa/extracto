import ts from 'typescript';

export const SHARED_TYPES = ['Action', 'AdvertPage', 'CollectionPage', 'FetchJobData', 'FetchResult'] as const;
export type SharedType = (typeof SHARED_TYPES)[number];

export type Shape = Map<string, string>;

export function readShapes(files: string[]): Map<SharedType, Shape> {
  const program = ts.createProgram(files, { strict: true, target: ts.ScriptTarget.ES2022, noEmit: true, types: [] });
  const errors = ts.getPreEmitDiagnostics(program);
  if (errors.length > 0) {
    throw new Error(errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'));
  }
  const checker = program.getTypeChecker();
  const declarations = files.flatMap((file) => {
    const module = checker.getSymbolAtLocation(program.getSourceFile(file)!);
    return module ? checker.getExportsOfModule(module) : [];
  });
  const shapes = new Map<SharedType, Shape>();
  for (const name of SHARED_TYPES) {
    const symbol = declarations.find((candidate) => candidate.name === name);
    if (!symbol) continue;
    const shape: Shape = new Map();
    describe(checker, checker.getDeclaredTypeOfSymbol(symbol), name, shape);
    shapes.set(name, shape);
  }
  return shapes;
}

function describe(checker: ts.TypeChecker, type: ts.Type, path: string, shape: Shape): void {
  if (type.isUnion() && type.types.some((member) => member.flags & ts.TypeFlags.Object)) {
    type.types.forEach((member) => describe(checker, member, `${path}<${tagOf(checker, member)}>`, shape));
    return;
  }
  if (checker.isArrayType(type)) {
    shape.set(path, 'array');
    describe(checker, checker.getTypeArguments(type as ts.TypeReference)[0], `${path}[]`, shape);
    return;
  }
  if (!(type.flags & ts.TypeFlags.Object) || type.symbol?.name === 'Date') {
    shape.set(path, leafName(checker, type));
    return;
  }
  const index = checker.getIndexTypeOfType(type, ts.IndexKind.String);
  if (index) describe(checker, index, `${path}[*]`, shape);
  checker.getPropertiesOfType(type).forEach((property) => describeProperty(checker, property, path, shape));
}

function describeProperty(checker: ts.TypeChecker, property: ts.Symbol, parent: string, shape: Shape): void {
  const path = `${parent}.${property.name}`;
  const optional = Boolean(property.flags & ts.SymbolFlags.Optional);
  const declared = checker.getTypeOfSymbol(property);
  describe(checker, optional ? checker.getNonNullableType(declared) : declared, path, shape);
  shape.set(`${path} (presence)`, optional ? 'optional' : 'required');
}

function leafName(checker: ts.TypeChecker, type: ts.Type): string {
  const members = type.isUnion() ? type.types : [type];
  return members.map((member) => checker.typeToString(member)).sort().join(' | ');
}

function tagOf(checker: ts.TypeChecker, member: ts.Type): string {
  const tag = member.getProperty('type');
  return tag ? checker.typeToString(checker.getTypeOfSymbol(tag)).replace(/"/g, '') : checker.typeToString(member);
}

export function compareShapes(reference: Shape, copy: Shape): string[] {
  const paths = [...new Set([...reference.keys(), ...copy.keys()])].sort();
  return paths
    .filter((path) => reference.get(path) !== copy.get(path))
    .map((path) => `${path}: ${reference.get(path) ?? 'not declared'} != ${copy.get(path) ?? 'not declared'}`);
}

export function compareNamedFieldsInEveryVariant(reference: Shape, partial: Shape): string[] {
  const variants = [...new Set([...reference.keys()].map((path) => path.split('.')[0]))];
  const named = [...partial].filter(([path]) => !path.includes('[*]') && !path.endsWith('(presence)'));
  return named.flatMap(([path, declared]) => {
    const field = path.slice(path.indexOf('.'));
    return variants
      .filter((variant) => !accepts(declared, reference.get(`${variant}${field}`)))
      .map((variant) => `${variant}${field}: ${reference.get(`${variant}${field}`) ?? 'not declared'} != ${declared}`);
  });
}

function accepts(declared: string, actual: string | undefined): boolean {
  return actual === declared || (declared === 'string' && Boolean(actual?.startsWith('"')));
}
