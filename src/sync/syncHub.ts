export interface SyncHubPackageRef {
  packageId: string
  sourceDeviceId: string
  fileName: string
  packageSequence: number
}

export interface SyncHubAcknowledgementRef {
  packageId: string
  acknowledgingDeviceId: string
  fileName: string
}

export interface ProjectFlowSyncHub {
  getHubId(): Promise<string>
  publishPackage(input: {
    sourceDeviceId: string
    packageId: string
    packageSequence: number
    encryptedPackage: string
  }): Promise<SyncHubPackageRef>
  listPackages(excludeDeviceId?: string): Promise<SyncHubPackageRef[]>
  readPackage(ref: SyncHubPackageRef): Promise<string>
  publishAcknowledgement(input: {
    acknowledgingDeviceId: string
    packageId: string
    signedAcknowledgement: string
  }): Promise<SyncHubAcknowledgementRef>
  listAcknowledgements(acknowledgingDeviceId: string): Promise<SyncHubAcknowledgementRef[]>
  readAcknowledgement(ref: SyncHubAcknowledgementRef): Promise<string>
}
