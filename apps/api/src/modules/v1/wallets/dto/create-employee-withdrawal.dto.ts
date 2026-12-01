import { IsString, IsUUID, Matches } from 'class-validator';

export class CreateEmployeeWithdrawalDto {
  @IsUUID('4')
  externalAccountId: string;

  /** Stablecoin amount to send from the employee's wallet, for example "125.50". */
  @IsString()
  @Matches(/^\d{1,15}(\.\d{1,6})?$/)
  amount: string;

  /** One client-generated ID per withdrawal; retrying with the same ID never sends twice. */
  @IsUUID('4')
  requestId: string;
}
