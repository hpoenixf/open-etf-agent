// Structural seam for the already validated local encoding adapter. Neither
// current material search nor the acquisition owner chooses a transport here.
export type Identity = Readonly<{ model: string; manifestSha256: string }>;
export type Input = Readonly<{ kind: 'document' | 'query'; id: string; text: string }>;
type Tokenize = Input & Readonly<{ truncation: false; signal?: AbortSignal }>;
type Encode = Tokenize &
  Readonly<{ tokenIds: readonly number[]; tokenIdsSha256: string; inputSha256: string }>;
type Tokenized = { tokenIds: readonly unknown[]; truncated: boolean };
type Encoded = { vector: readonly unknown[]; tokenIdsSha256: string; truncated: boolean };
export interface Backend {
  readonly identity?: Identity;
  readonly maxTokens: number;
  tokenize(input: Tokenize): Tokenized | Promise<Tokenized>;
  encodeDocument(input: Encode): Encoded | Promise<Encoded>;
  encodeQuery(input: Encode): Encoded | Promise<Encoded>;
}
export type Receipt = Readonly<{
  kind: Input['kind'];
  id: string;
  inputSha256: string;
  tokenIdsSha256: string;
  tokenCount: number;
  vector: readonly number[];
}>;
