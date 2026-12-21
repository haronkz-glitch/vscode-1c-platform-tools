import type { MetadataSourceProvider } from '../metadata/metadataSource';
import type { QueryMetadataSource } from '../metadata/queries/queryMetadataSource';
import type { SourceProvider } from '../../contracts/sourceProvider';

export class BslMetadata {
	readonly readCommonModuleFlags?: SourceProvider['readCommonModuleFlags'];
	readonly listMetadata?: SourceProvider['listMetadata'];
	readonly readMetadataOwner?: SourceProvider['readMetadataOwner'];
	readonly readMetadataMembers?: SourceProvider['readMetadataMembers'];
	readonly resolveMetadataType?: SourceProvider['resolveMetadataType'];
	readonly readMetadataProperties?: SourceProvider['readMetadataProperties'];
	readonly readMetadataRelations?: SourceProvider['readMetadataRelations'];
	readonly readQueryTable?: SourceProvider['readQueryTable'];
	readonly readQueryFieldType?: SourceProvider['readQueryFieldType'];

	constructor(metadata?: MetadataSourceProvider, queryMetadata?: QueryMetadataSource) {
		if (metadata) {
			this.readCommonModuleFlags = metadata.readCommonModuleFlags.bind(metadata);
			this.listMetadata = metadata.listMetadata;
			this.readMetadataOwner = metadata.readMetadataOwner;
			this.readMetadataMembers = metadata.readMetadataMembers;
			this.resolveMetadataType = metadata.resolveMetadataType;
			this.readMetadataProperties = metadata.readMetadataProperties;
			this.readMetadataRelations = metadata.readMetadataRelations;
		}
		if (queryMetadata) {
			this.readQueryTable = queryMetadata.read.bind(queryMetadata);
			this.readQueryFieldType = queryMetadata.fieldType.bind(queryMetadata);
		}
	}
}
