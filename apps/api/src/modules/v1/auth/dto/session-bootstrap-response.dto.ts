import { ApiProperty } from '@nestjs/swagger';

export class SessionUserDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  email: string;

  @ApiProperty()
  role: string;

  @ApiProperty()
  hasPassword: boolean;
}

export class SessionWorkspaceMemberDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  role: string;

  @ApiProperty()
  isActive: boolean;

  @ApiProperty({
    description:
      'Active members who report to this member; lets the client skip loading the full member list to decide on team views.',
  })
  directReportsCount: number;
}

export class SessionWorkspaceDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty()
  slug: string;

  @ApiProperty()
  isActive: boolean;

  @ApiProperty({ required: false })
  logoUrl?: string;

  @ApiProperty({ required: false })
  timezone?: string;

  @ApiProperty({ required: false })
  preferredCurrency?: string;

  @ApiProperty({ required: false })
  countryCode?: string;

  @ApiProperty({ type: SessionWorkspaceMemberDto })
  member: SessionWorkspaceMemberDto;

  @ApiProperty()
  entitled: boolean;

  @ApiProperty()
  needsPayment: boolean;

  @ApiProperty({ nullable: true })
  plan: string | null;
}

export class SessionBootstrapResponseDto {
  @ApiProperty({ type: SessionUserDto })
  user: SessionUserDto;

  @ApiProperty()
  paymentsEnabled: boolean;

  @ApiProperty()
  featureGatingEnabled: boolean;

  @ApiProperty({ nullable: true })
  analyticsDistinctId: string | null;

  @ApiProperty({ type: [SessionWorkspaceDto] })
  workspaces: SessionWorkspaceDto[];
}
